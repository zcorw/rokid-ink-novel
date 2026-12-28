import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

test('preview/import-preview.html is zero-dependency static HTML with valid inline JavaScript', async () => {
  const html = await readFile(new URL('../preview/import-preview.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /https?:\/\//i, 'static previewer must not depend on external URLs/CDNs');
  assert.match(html, /webkitdirectory/, 'should support loading whole local book directories');
  assert.match(html, /100 章\/桶|BUCKET_SIZE = 100/);

  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(match, 'inline script block must exist');
  // Parse script via Node VM to guarantee zero syntax errors
  assert.doesNotThrow(() => new vm.Script(match[1]));
});
