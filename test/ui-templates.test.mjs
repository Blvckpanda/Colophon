/**
 * ui-templates.test.mjs — the local UI's saved templates screen and its
 * token-gated /templates session-store routes.
 *
 * Pure/page tests pin the Saved templates and Template editor screen contracts
 * without Chromium. HTTP tests pin the route gate, validation errors,
 * save/list/get/delete lifecycle, previews and newest-first ordering without a
 * browser.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createUiServer,
  analyzeTemplatePlaceholders,
  templateEditorBatchTemplate,
} from '../src/ui/server.js';

const TOKEN = 'ui-templates-test-token-0123456789';

async function startUi() {
  const server = createUiServer({ token: TOKEN });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return { server, url: `http://127.0.0.1:${port}` };
}

async function closeUi(server) {
  if (server.batchManager) await server.batchManager.close();
  await new Promise((resolve) => {
    try {
      server.closeAllConnections?.();
    } catch {
      /* already gone */
    }
    server.close(() => resolve());
  });
}

test('ui templates: page carries the saved templates screen contract without external scripts', async () => {
  const { server, url } = await startUi();
  try {
    const page = await (await fetch(`${url}/?key=${TOKEN}`)).text();
    for (const hook of [
      'id="openTemplates"',
      'id="templatesScreen"',
      'class="batch-header"',
      'id="templatesConn"',
      'id="templatesTitle"',
      'id="templatesRefresh"',
      'id="templatesSearch"',
      'id="templatesImport"',
      'id="templatesImportInput"',
      'accept=".json,application/json"',
      'id="templatesExport"',
      'Import JSON',
      'Export JSON',
      'colophon-templates.json',
      '/templates/export',
      '/templates/import',
      'id="saveCurrentTemplate"',
      'Save current template',
      'id="newTemplate"',
      'New template',
      'id="openTemplateEditor"',
      'id="templatesSavePanel"',
      'id="templateSaveName"',
      'id="confirmSaveTemplate"',
      'id="cancelSaveTemplate"',
      'id="templatesActionError"',
      'id="templatesEmpty"',
      'id="templatesEmptyTitle"',
      'id="templatesEmptyText"',
      'No saved templates',
      'id="templatesLoading"',
      'Loading saved templates',
      'id="templatesError"',
      'Could not load templates',
      'id="templatesList"',
      'id="templateEditorScreen"',
      'id="templateEditorConn"',
      'id="templateEditorConnText"',
      'Template editor · local UI',
      'id="templateEditorLoading"',
      'Loading template',
      'id="templateEditorLoadError"',
      'Could not load template',
      'id="templateEditorLoadErrorText"',
      'id="templateEditorWorkspace"',
      'id="templateEditorName"',
      'id="templateEditorHtml"',
      'id="templateEditorCounts"',
      '0 characters · 0 lines',
      'id="templateEditorPlaceholders"',
      'id="templateEditorPlaceholderCount"',
      'id="templateEditorPlaceholderList"',
      'id="templateEditorPlaceholderEmpty"',
      'id="templateEditorPlaceholderWarnings"',
      'No {{field}} placeholders detected.',
      'Placeholders',
      'template-editor-placeholder-item',
      'template-editor-placeholder-warning',
      'occurrence',
      'analyzeTemplatePlaceholders',
      'id="templateEditorProfile"',
      'id="templateEditorProfileChips"',
      'id="templateEditorMaxPages"',
      'id="templateEditorFormError"',
      'id="templateEditorSaved"',
      'id="templateEditorRevisions"',
      'id="templateEditorRevisionCount"',
      'id="templateEditorRevisionList"',
      'id="templateEditorRevisionEmpty"',
      'Revision history',
      'No previous revisions yet.',
      'template-editor-revision-restore',
      'template-editor-revision-time',
      'Revision restored ·',
      'renderRevisions',
      'restoreTemplateRevision',
      'id="templateEditorSave"',
      'id="templateEditorUseInBatch"',
      'id="templateEditorCancel"',
      'Save template',
      'Use in batch',
      'Cancel',
      'Template editor · local UI',
      'templateEditorBatchTemplate',
      'colophonUi.closeTemplatesScreen',
      'colophonUi.loadBatchTemplate(result.template)',
      "el('batchRun').focus()",
      'name="templateEditorProfile"',
      'Template saved ·',
      'position: sticky',
      'grid-template-columns: minmax(0, 1fr) 300px',
      'Use in batch',
      'Edit',
      'Preview',
      'Delete',
      'profile-badge',
      'template-row',
      'template-icon',
      'template-preview',
      'grid-template-areas: "icon main" "actions actions"',
      'colophonUi.getBatchTemplate',
      'colophonUi.loadBatchTemplate',
      'colophonUi.openTemplateEditor',
      'colophonUi.refreshTemplates',
      '/templates',
    ]) {
      assert.ok(page.includes(hook), `templates page must contain ${hook}`);
    }
    assert.ok(page.includes(TOKEN), 'page embeds its session token');
    assert.doesNotMatch(page, /<script src=/, 'local UI stays self-contained');
    assert.match(page, /@media \(max-width: 760px\)/);
  } finally {
    await closeUi(server);
  }
});

test('ui templates: placeholder analysis reports unique fields with counts and inline warnings', () => {
  const analysis = analyzeTemplatePlaceholders(
    '<p>{{name}} {{ name }} {{amount}}</p><p>{{}} {{   }} {{1bad}} {{bad name}} {{a.b-c_1}}</p><p>{{amount}}</p>'
  );
  assert.deepEqual(analysis.fields, [
    { name: 'name', count: 2 },
    { name: 'amount', count: 2 },
    { name: 'a.b-c_1', count: 1 },
  ]);
  assert.deepEqual(analysis.warnings, [
    { token: '{{}}', reason: 'empty placeholder name' },
    { token: '{{   }}', reason: 'empty placeholder name' },
    { token: '{{1bad}}', reason: 'malformed placeholder name' },
    { token: '{{bad name}}', reason: 'malformed placeholder name' },
  ]);
  assert.deepEqual(analyzeTemplatePlaceholders('<p>plain</p>'), { fields: [], warnings: [] });
  assert.deepEqual(analyzeTemplatePlaceholders(''), { fields: [], warnings: [] });
  assert.deepEqual(analyzeTemplatePlaceholders(null), { fields: [], warnings: [] });
  assert.deepEqual(analyzeTemplatePlaceholders('{{}} {{}} {{1bad}} {{1bad}}').warnings, [
    { token: '{{}}', reason: 'empty placeholder name' },
    { token: '{{1bad}}', reason: 'malformed placeholder name' },
  ]);
});

test('ui templates: template editor batch payload validates and forwards without saving', () => {
  assert.deepEqual(
    templateEditorBatchTemplate({
      name: '  invoice.html  ',
      html: '<main><section><p>{{name}}</p></section></main>',
      profile: 'document',
      maxPages: '3',
    }),
    {
      ok: true,
      template: {
        name: 'invoice.html',
        html: '<main><section><p>{{name}}</p></section></main>',
        profile: 'document',
        maxPages: 3,
      },
    }
  );
  assert.deepEqual(
    templateEditorBatchTemplate({ name: '', html: '<p>x</p>', profile: 'web', maxPages: '' }),
    {
      ok: true,
      template: { name: 'template.html', html: '<p>x</p>', profile: 'web', maxPages: null },
    }
  );
  assert.deepEqual(templateEditorBatchTemplate({ html: '<p>x</p>', maxPages: 2 }), {
    ok: true,
    template: { name: 'template.html', html: '<p>x</p>', profile: 'web', maxPages: 2 },
  });
  const noHtml = templateEditorBatchTemplate({ name: 'draft.html', html: '   ' });
  assert.equal(noHtml.ok, false);
  assert.equal(noHtml.focus, 'html');
  assert.match(noHtml.error, /HTML must not be empty/);
  const badBudget = templateEditorBatchTemplate({ name: 'draft.html', html: '<p>x</p>', maxPages: '1.5' });
  assert.equal(badBudget.ok, false);
  assert.equal(badBudget.focus, 'maxPages');
  assert.match(badBudget.error, /Page budget must be a whole number of pages/);
  const empty = templateEditorBatchTemplate(null);
  assert.equal(empty.ok, false);
  assert.equal(empty.focus, 'html');
});

test('ui templates: routes require the token and validation errors are loud', async () => {
  const { server, url } = await startUi();
  try {
    for (const [method, p] of [
      ['GET', '/templates'],
      ['POST', '/templates'],
      ['GET', '/templates/export'],
      ['POST', '/templates/import'],
      ['GET', '/templates/abc'],
      ['DELETE', '/templates/abc'],
    ]) {
      const res = await fetch(url + p, {
        method,
        headers: { connection: 'close', ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
        body: method === 'POST' ? '{}' : undefined,
      });
      assert.equal(res.status, 403, `${method} ${p} without key`);
    }

    const empty = await fetch(`${url}/templates?key=${TOKEN}`);
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), { ok: true, templates: [] });

    const unknown = await fetch(`${url}/templates/nope?key=${TOKEN}`);
    assert.equal(unknown.status, 404);
    assert.equal((await unknown.json()).ok, false);
    const unknownDelete = await fetch(`${url}/templates/nope?key=${TOKEN}`, { method: 'DELETE' });
    assert.equal(unknownDelete.status, 404);
    assert.equal((await unknownDelete.json()).ok, false);
    assert.equal((await fetch(`${url}/templates?key=${TOKEN}`, { method: 'PUT' })).status, 405);
    const postExport = await fetch(`${url}/templates/export?key=${TOKEN}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(postExport.status, 405);
    assert.equal((await fetch(`${url}/templates/export?key=${TOKEN}`, { method: 'DELETE' })).status, 405);
    assert.equal((await fetch(`${url}/templates/import?key=${TOKEN}`)).status, 405);
    const postItem = await fetch(`${url}/templates/abc?key=${TOKEN}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(postItem.status, 405);
    const putUnknown = await fetch(`${url}/templates/abc?key=${TOKEN}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'x.html', html: '<p>x</p>' }),
    });
    assert.equal(putUnknown.status, 404);
    assert.equal((await putUnknown.json()).ok, false);

    const post = async (body, contentType = 'application/json') => {
      const res = await fetch(`${url}/templates?key=${TOKEN}`, {
        method: 'POST',
        headers: { 'content-type': contentType },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() };
    };
    const badType = await post('{}', 'text/plain');
    assert.equal(badType.status, 415);
    assert.match(badType.body.error, /application\/json/);

    for (const [payload, pattern] of [
      [[], /body must be a JSON object/],
      [{}, /name must be a non-empty string/],
      [{ name: '   ', html: '<p>x</p>' }, /name must be a non-empty string/],
      [{ name: 'x'.repeat(161), html: '<p>x</p>' }, /name must be 160 characters or fewer/],
      [{ name: 't.html' }, /html must be a non-empty HTML string/],
      [{ name: 't.html', html: '   ' }, /html must be a non-empty HTML string/],
      [{ name: 't.html', html: '<p>x</p>', profile: 'bogus' }, /profile must be one of/],
      [{ name: 't.html', html: '<p>x</p>', maxPages: 0 }, /maxPages must be a positive integer/],
      [{ name: 't.html', html: '<p>x</p>', maxPages: '1.5' }, /maxPages must be a positive integer/],
    ]) {
      const res = await post(payload);
      assert.equal(res.status, 400, JSON.stringify(payload));
      assert.equal(res.body.ok, false);
      assert.match(res.body.error, pattern);
    }
  } finally {
    await closeUi(server);
  }
});

test('ui templates: save, list newest first, retrieve and delete templates', async () => {
  const { server, url } = await startUi();
  const post = async (body) => {
    const res = await fetch(`${url}/templates?key=${TOKEN}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  try {
    const htmlA =
      '<!DOCTYPE html>\n<html>\n<body>\n<main><section><h1>Invoice</h1></section></main>\n</body>\n</html>';
    const savedA = await post({ name: 'invoice.html', html: htmlA, profile: 'DOCUMENT', maxPages: '2' });
    assert.equal(savedA.status, 200, JSON.stringify(savedA.body));
    assert.equal(savedA.body.ok, true);
    const a = savedA.body.template;
    assert.match(a.id, /^tpl-[0-9a-f]+$/);
    assert.equal(a.name, 'invoice.html');
    assert.equal(a.profile, 'document');
    assert.equal(a.maxPages, 2);
    assert.equal(a.bytes, Buffer.byteLength(htmlA, 'utf8'));
    assert.equal(a.html, htmlA);
    assert.ok(a.preview.includes('<!DOCTYPE html>'));
    assert.ok(a.preview.includes('Invoice'));
    assert.ok(a.createdAt && a.updatedAt);
    assert.deepEqual(a.revisions, []);

    const savedB = await post({
      name: '  plain template  ',
      html: '<main><section><p>Plain</p></section></main>',
    });
    assert.equal(savedB.status, 200, JSON.stringify(savedB.body));
    const b = savedB.body.template;
    assert.equal(b.name, 'plain template');
    assert.equal(b.profile, 'web');
    assert.equal(b.maxPages, null);
    assert.ok(b.preview.includes('Plain'));

    const list = await (await fetch(`${url}/templates?key=${TOKEN}`)).json();
    assert.equal(list.ok, true);
    assert.deepEqual(list.templates.map((t) => t.id), [b.id, a.id], 'newest first');
    assert.equal(list.templates[0].name, 'plain template');
    assert.equal(list.templates[1].profile, 'document');
    assert.equal(list.templates[1].maxPages, 2);

    const detail = await (await fetch(`${url}/templates/${a.id}?key=${TOKEN}`)).json();
    assert.equal(detail.ok, true);
    assert.equal(detail.template.html, htmlA);
    assert.equal(detail.template.id, a.id);

    // Edit in place: rename, replace HTML/profile/page budget, keep id and createdAt.
    const updatedHtml =
      '<!DOCTYPE html>\n<html>\n<body>\n<main><section><h1>Updated Invoice</h1></section></main>\n</body>\n</html>';
    const putRes = await fetch(`${url}/templates/${a.id}?key=${TOKEN}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'invoice-renamed.html',
        html: updatedHtml,
        profile: 'archive',
        maxPages: 3,
      }),
    });
    assert.equal(putRes.status, 200, await putRes.clone().text());
    const updated = (await putRes.json()).template;
    assert.equal(updated.id, a.id);
    assert.equal(updated.createdAt, a.createdAt);
    assert.ok(Date.parse(updated.updatedAt) > Date.parse(a.updatedAt));
    assert.equal(updated.name, 'invoice-renamed.html');
    assert.equal(updated.html, updatedHtml);
    assert.equal(updated.profile, 'archive');
    assert.equal(updated.maxPages, 3);
    assert.equal(updated.bytes, Buffer.byteLength(updatedHtml, 'utf8'));
    assert.ok(updated.preview.includes('Updated Invoice'));
    assert.equal(updated.revisions.length, 1);
    assert.match(updated.revisions[0].id, /^rev-[0-9a-f]+$/);
    assert.equal(updated.revisions[0].name, 'invoice.html');
    assert.equal(updated.revisions[0].html, htmlA);
    assert.equal(updated.revisions[0].profile, 'document');
    assert.equal(updated.revisions[0].maxPages, 2);
    assert.equal(updated.revisions[0].updatedAt, a.updatedAt);
    const listAfterUpdate = await (await fetch(`${url}/templates?key=${TOKEN}`)).json();
    assert.deepEqual(listAfterUpdate.templates.map((t) => t.id), [b.id, a.id], 'in-place edit keeps order');
    assert.equal(listAfterUpdate.templates[1].name, 'invoice-renamed.html');

    // PATCH validates and updates the same fields.
    const patchedHtml = '<main><section><p>Patched template</p></section></main>';
    const patchRes = await fetch(`${url}/templates/${a.id}?key=${TOKEN}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'invoice-patched.html',
        html: patchedHtml,
        profile: 'web',
        maxPages: null,
      }),
    });
    assert.equal(patchRes.status, 200);
    const patched = (await patchRes.json()).template;
    assert.equal(patched.id, a.id);
    assert.equal(patched.name, 'invoice-patched.html');
    assert.equal(patched.profile, 'web');
    assert.equal(patched.maxPages, null);
    assert.equal(patched.html, patchedHtml);
    assert.ok(patched.preview.includes('Patched template'));
    assert.ok(Date.parse(patched.updatedAt) > Date.parse(updated.updatedAt));
    assert.equal(patched.revisions.length, 2);
    assert.deepEqual(patched.revisions.map((r) => r.name), ['invoice-renamed.html', 'invoice.html']);
    assert.equal(patched.revisions[0].html, updatedHtml);
    assert.equal(patched.revisions[0].updatedAt, updated.updatedAt);

    // Update validation matches save, and a rejected update leaves the entry untouched.
    const badUpdates = [
      [{ name: '   ', html: '<p>x</p>' }, 400, /name must be a non-empty string/],
      [{ name: 'x.html', html: '   ' }, 400, /html must be a non-empty HTML string/],
      [{ name: 'x.html', html: '<p>x</p>', profile: 'bogus' }, 400, /profile must be one of/],
      [{ name: 'x.html', html: '<p>x</p>', maxPages: 0 }, 400, /maxPages must be a positive integer/],
    ];
    for (const [payload, status, pattern] of badUpdates) {
      const res = await fetch(`${url}/templates/${a.id}?key=${TOKEN}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      assert.equal(res.status, status, JSON.stringify(payload));
      assert.match((await res.json()).error, pattern);
    }
    const wrongType = await fetch(`${url}/templates/${a.id}?key=${TOKEN}`, {
      method: 'PUT',
      headers: { 'content-type': 'text/plain' },
      body: '{}',
    });
    assert.equal(wrongType.status, 415);
    const unchanged = await (await fetch(`${url}/templates/${a.id}?key=${TOKEN}`)).json();
    assert.equal(unchanged.template.name, 'invoice-patched.html');
    assert.equal(unchanged.template.html, patchedHtml);
    assert.equal(unchanged.template.updatedAt, patched.updatedAt);
    assert.equal(unchanged.template.revisions.length, 2);
    assert.deepEqual(unchanged.template.revisions.map((r) => r.name), [
      'invoice-renamed.html',
      'invoice.html',
    ]);

    const deletedA = await fetch(`${url}/templates/${a.id}?key=${TOKEN}`, { method: 'DELETE' });
    assert.equal(deletedA.status, 200);
    assert.deepEqual(await deletedA.json(), { ok: true, deleted: true, id: a.id });
    assert.equal((await fetch(`${url}/templates/${a.id}?key=${TOKEN}`)).status, 404);
    const afterDelete = await (await fetch(`${url}/templates?key=${TOKEN}`)).json();
    assert.deepEqual(afterDelete.templates.map((t) => t.id), [b.id]);

    const deletedB = await fetch(`${url}/templates/${b.id}?key=${TOKEN}`, { method: 'DELETE' });
    assert.equal(deletedB.status, 200);
    assert.equal((await fetch(`${url}/templates/${b.id}?key=${TOKEN}`, { method: 'DELETE' })).status, 404);
    assert.deepEqual(await (await fetch(`${url}/templates?key=${TOKEN}`)).json(), { ok: true, templates: [] });
  } finally {
    await closeUi(server);
  }
});

test('ui templates: revision history caps at five and restore keeps the current version', async () => {
  const { server, url } = await startUi();
  const put = async (id, body) => {
    const res = await fetch(`${url}/templates/${id}?key=${TOKEN}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  try {
    const postRes = await fetch(`${url}/templates?key=${TOKEN}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'v0.html', html: '<p>v0</p>' }),
    });
    assert.equal(postRes.status, 200);
    let current = (await postRes.json()).template;
    assert.deepEqual(current.revisions, []);
    const createdAt = current.createdAt;
    for (let i = 1; i <= 7; i++) {
      const previous = current;
      const res = await put(current.id, {
        name: 'v' + i + '.html',
        html: '<p>v' + i + '</p>',
        profile: i === 2 ? 'document' : 'web',
        maxPages: i === 2 ? 2 : null,
      });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      current = res.body.template;
      assert.ok(current.revisions.length <= 5, 'keeps at most five revisions');
      assert.equal(current.revisions[0].name, previous.name);
      assert.equal(current.revisions[0].html, previous.html);
      assert.equal(current.revisions[0].profile, previous.profile);
      assert.equal(current.revisions[0].maxPages, previous.maxPages);
      assert.equal(current.revisions[0].bytes, previous.bytes);
      assert.equal(current.revisions[0].updatedAt, previous.updatedAt);
      assert.ok(Date.parse(current.updatedAt) > Date.parse(previous.updatedAt));
    }
    assert.equal(current.revisions.length, 5);
    assert.deepEqual(current.revisions.map((r) => r.name), [
      'v6.html',
      'v5.html',
      'v4.html',
      'v3.html',
      'v2.html',
    ]);
    const v2 = current.revisions.find((r) => r.name === 'v2.html');
    assert.equal(v2.profile, 'document');
    assert.equal(v2.maxPages, 2);
    assert.equal(v2.html, '<p>v2</p>');
    const target = current.revisions.find((r) => r.name === 'v3.html');
    const beforeRestore = current;
    const restore = await put(current.id, {
      name: target.name,
      html: target.html,
      profile: target.profile,
      maxPages: target.maxPages,
    });
    assert.equal(restore.status, 200, JSON.stringify(restore.body));
    const restored = restore.body.template;
    assert.equal(restored.id, current.id);
    assert.equal(restored.createdAt, createdAt);
    assert.equal(restored.name, 'v3.html');
    assert.equal(restored.html, '<p>v3</p>');
    assert.equal(restored.profile, target.profile);
    assert.equal(restored.maxPages, target.maxPages);
    assert.equal(restored.revisions.length, 5);
    assert.equal(restored.revisions[0].name, 'v7.html', 'current version kept in history');
    assert.equal(restored.revisions[0].html, '<p>v7</p>');
    assert.equal(restored.revisions[0].updatedAt, beforeRestore.updatedAt);
    const detail = await (await fetch(`${url}/templates/${restored.id}?key=${TOKEN}`)).json();
    assert.equal(detail.template.html, '<p>v3</p>');
    assert.deepEqual(detail.template.revisions.map((r) => r.name), restored.revisions.map((r) => r.name));
    const deleted = await fetch(`${url}/templates/${restored.id}?key=${TOKEN}`, { method: 'DELETE' });
    assert.equal(deleted.status, 200);
    assert.equal((await fetch(`${url}/templates/${restored.id}?key=${TOKEN}`)).status, 404);
    assert.deepEqual(await (await fetch(`${url}/templates?key=${TOKEN}`)).json(), { ok: true, templates: [] });
  } finally {
    await closeUi(server);
  }
});



test('ui templates: export is deterministic and carries names, profiles, budgets and HTML', async () => {
  const { server, url } = await startUi();
  try {
    const empty = await fetch(`${url}/templates/export?key=${TOKEN}`);
    assert.equal(empty.status, 200);
    assert.match(empty.headers.get('content-type'), /^application\/json/);
    assert.equal(empty.headers.get('content-disposition'), 'attachment; filename="colophon-templates.json"');
    assert.equal(await empty.text(), JSON.stringify({ ok: true, count: 0, templates: [] }, null, 2) + '\n');

    const post = async (body) => {
      const res = await fetch(`${url}/templates?key=${TOKEN}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 200);
      return (await res.json()).template;
    };
    const htmlA =
      '<!DOCTYPE html>\n<html>\n<body>\n<main><section><h1>Alpha</h1></section></main>\n</body>\n</html>';
    const htmlB = '<main><section><p>Beta</p></section></main>';
    const a = await post({ name: 'alpha.html', html: htmlA, profile: 'DOCUMENT', maxPages: 3 });
    await post({ name: 'beta.html', html: htmlB });
    const updatedHtml = '<main><section><h1>Alpha edited</h1></section></main>';
    const putRes = await fetch(`${url}/templates/${a.id}?key=${TOKEN}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'alpha-renamed.html',
        html: updatedHtml,
        profile: 'archive',
        maxPages: 4,
      }),
    });
    assert.equal(putRes.status, 200);

    const res1 = await fetch(`${url}/templates/export?key=${TOKEN}`);
    assert.equal(res1.status, 200);
    assert.match(res1.headers.get('content-type'), /^application\/json/);
    assert.equal(res1.headers.get('content-disposition'), 'attachment; filename="colophon-templates.json"');
    const text1 = await res1.text();
    const text2 = await (await fetch(`${url}/templates/export?key=${TOKEN}`)).text();
    assert.equal(text1, text2, 'repeated exports are byte-identical');
    assert.equal(
      text1,
      JSON.stringify(
        {
          ok: true,
          count: 2,
          templates: [
            { name: 'beta.html', profile: 'web', maxPages: null, html: htmlB },
            { name: 'alpha-renamed.html', profile: 'archive', maxPages: 4, html: updatedHtml },
          ],
        },
        null,
        2
      ) + '\n'
    );
    const parsed = JSON.parse(text1);
    assert.deepEqual(Object.keys(parsed.templates[0]), ['name', 'profile', 'maxPages', 'html']);
    assert.equal(parsed.templates[1].name, 'alpha-renamed.html');
  } finally {
    await closeUi(server);
  }
});

test('ui templates: import validates every template, reports failures loudly and preserves order', async () => {
  const { server, url } = await startUi();
  const postJson = async (p, body, contentType = 'application/json') => {
    const res = await fetch(`${url}${p}${p.includes('?') ? '&' : '?'}key=${TOKEN}`, {
      method: 'POST',
      headers: { 'content-type': contentType },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  try {
    const existing = (await postJson('/templates', { name: 'existing.html', html: '<p>Existing</p>' })).body
      .template;
    assert.ok(existing.id);

    const badType = await postJson('/templates/import', '{}', 'text/plain');
    assert.equal(badType.status, 415);
    assert.match(badType.body.error, /application\/json/);
    const badJson = await postJson('/templates/import', '{not json');
    assert.equal(badJson.status, 400);
    assert.match(badJson.body.error, /invalid JSON body/);

    for (const [payload, pattern] of [
      [null, /import body must be a JSON object/],
      [[], /import body must be a JSON object/],
      [{}, /templates must be an array/],
      [{ templates: 'nope' }, /templates must be an array/],
      [{ templates: [] }, /templates must contain at least one template/],
    ]) {
      const res = await postJson('/templates/import', payload);
      assert.equal(res.status, 400, JSON.stringify(payload));
      assert.equal(res.body.ok, false);
      assert.match(res.body.error, pattern);
    }

    const firstHtml = '<main><section><h1>First imported</h1></section></main>';
    const secondHtml = '<main><section><p>Second imported</p></section></main>';
    const partial = await postJson('/templates/import', {
      templates: [
        { name: 'first.html', html: firstHtml, profile: 'DOCUMENT', maxPages: '2' },
        { name: '   ', html: '<p>x</p>' },
        { name: 'second.html', html: secondHtml },
      ],
    });
    assert.equal(partial.status, 200, JSON.stringify(partial.body));
    assert.equal(partial.body.ok, true);
    assert.equal(partial.body.imported, 2);
    assert.equal(partial.body.failed, 1);
    assert.equal(partial.body.failures.length, 1);
    assert.equal(partial.body.failures[0].index, 1);
    assert.match(partial.body.failures[0].error, /name must be a non-empty string/);
    assert.deepEqual(
      partial.body.templates.map((t) => t.name),
      ['first.html', 'second.html', 'existing.html'],
      'valid entries keep file order above existing templates'
    );
    const first = partial.body.templates[0];
    assert.match(first.id, /^tpl-[0-9a-f]+$/);
    assert.equal(first.profile, 'document');
    assert.equal(first.maxPages, 2);
    assert.equal(first.html, firstHtml);
    assert.equal(first.bytes, Buffer.byteLength(firstHtml, 'utf8'));
    assert.ok(first.preview.includes('First imported'));
    const second = partial.body.templates[1];
    assert.equal(second.profile, 'web');
    assert.equal(second.maxPages, null);

    const allInvalid = await postJson('/templates/import', {
      templates: [{ name: 'bad.html', html: '   ' }, 'nope'],
    });
    assert.equal(allInvalid.status, 400);
    assert.equal(allInvalid.body.ok, false);
    assert.match(allInvalid.body.error, /import failed/);
    assert.equal(allInvalid.body.imported, 0);
    assert.equal(allInvalid.body.failed, 2);
    assert.equal(allInvalid.body.failures.length, 2);
    assert.deepEqual(allInvalid.body.failures.map((f) => f.index), [0, 1]);
    assert.match(allInvalid.body.failures[0].error, /html must be a non-empty HTML string/);
    assert.equal(allInvalid.body.failures[1].error, 'template must be a JSON object');
    const afterInvalid = await (await fetch(`${url}/templates?key=${TOKEN}`)).json();
    assert.deepEqual(
      afterInvalid.templates.map((t) => t.name),
      ['first.html', 'second.html', 'existing.html'],
      'rejected import leaves the store unchanged'
    );

    const exported = await (await fetch(`${url}/templates/export?key=${TOKEN}`)).text();
    const other = await startUi();
    try {
      const importRes = await fetch(`${other.url}/templates/import?key=${TOKEN}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: exported,
      });
      assert.equal(importRes.status, 200);
      const importedBody = await importRes.json();
      assert.equal(importedBody.ok, true);
      assert.equal(importedBody.imported, 3);
      assert.equal(importedBody.failed, 0);
      assert.deepEqual(
        importedBody.templates.map((t) => t.name),
        ['first.html', 'second.html', 'existing.html']
      );
      const reExported = await (await fetch(`${other.url}/templates/export?key=${TOKEN}`)).text();
      assert.equal(reExported, exported, 'export round-trips byte-identically through import');
    } finally {
      await closeUi(other.server);
    }
  } finally {
    await closeUi(server);
  }
});

test('ui templates: import reports the saved-template limit loudly', async () => {
  const { server, url } = await startUi();
  try {
    const templates = Array.from({ length: 101 }, (_, i) => ({
      name: 'tpl-' + i + '.html',
      html: '<main><section><p>' + i + '</p></section></main>',
    }));
    const importRes = await fetch(`${url}/templates/import?key=${TOKEN}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ templates }),
    });
    assert.equal(importRes.status, 200);
    const body = await importRes.json();
    assert.equal(body.ok, true);
    assert.equal(body.imported, 100);
    assert.equal(body.failed, 1);
    assert.equal(body.failures.length, 1);
    assert.equal(body.failures[0].index, 100);
    assert.match(body.failures[0].error, /saved templates limit reached \(100\)/);
    assert.equal(body.templates.length, 100);
    assert.equal(body.templates[0].name, 'tpl-0.html');
    assert.equal(body.templates[99].name, 'tpl-99.html');

    const full = await fetch(`${url}/templates/import?key=${TOKEN}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ templates: [{ name: 'overflow.html', html: '<p>Overflow</p>' }] }),
    });
    assert.equal(full.status, 400);
    const fullBody = await full.json();
    assert.equal(fullBody.ok, false);
    assert.equal(fullBody.imported, 0);
    assert.equal(fullBody.failed, 1);
    assert.equal(fullBody.failures.length, 1);
    assert.match(fullBody.failures[0].error, /saved templates limit reached \(100\)/);
  } finally {
    await closeUi(server);
  }
});