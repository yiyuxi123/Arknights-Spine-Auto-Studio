// Run with node --test test/prts-resolve.mjs. Only metadata requests are allowed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveModelRef, pickSkinView } from '../src/prts.mjs';

const operator = '<div id="spine-root" data-id="char_1502_crosly"></div>';
const enemy = (id, name) => '<span id="SPINEDATA">' + JSON.stringify({
  prefix: 'https://example.test/assets/enemy_spine/' + id + '/', name,
  skin: { 默认: { 战斗: { file: id } } },
}) + '</span>';
const crowns = enemy('enemy_1502_crowns', '弑君者');

function wiki(t, pages, hits = []) {
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const path = decodeURIComponent(new URL(url).pathname);
    urls.push(path);
    if (path === '/api.php') return Response.json({ query: { search: hits.map(title => ({ title })) } });
    if (path === '/assets/char_spine/char_1502_crosly/meta.json') {
      return Response.json({ name: '弑君者', skin: { 默认: { 基建: { file: 'build_char_1502_crosly' } } } });
    }
    assert.ok(path.startsWith('/w/'), 'unexpected request ' + path);
    const html = pages[path.slice(3)];
    return html === undefined ? new Response('', { status: 404 }) : new Response(html);
  });
  return urls;
}

test('same name resolves independently in both modes, including full-width parentheses', async t => {
  const urls = wiki(t, { 弑君者: operator, '弑君者(敌方)': crowns });
  for (const name of ['弑君者', ' 弑君者（敌方） ', '弑君者(敌方)']) {
    const ref = await resolveModelRef({ enemy: name });
    assert.equal(ref.kind, 'enemy');
    assert.equal(ref.charId, 'enemy_1502_crowns');
    assert.equal(pickSkinView(ref.meta).view, '战斗');
    assert.equal(ref.meta.pageTitle, '弑君者(敌方)');
  }
  assert.ok(!urls.some(url => url.endsWith('meta.json')));
  const char = await resolveModelRef({ character: '弑君者' });
  assert.equal(char.kind, 'char');
  assert.equal(char.charId, 'char_1502_crosly');
  assert.equal(pickSkinView(char.meta).view, '基建');
  // The desktop passes the resolved ID to the next job.
  const again = await resolveModelRef({ key: 'enemy_1502_crowns' });
  assert.equal(again.meta.name, '弑君者');
  assert.equal(again.meta.pageTitle, '弑君者(敌方)');
});

test('an ordinary enemy and a page with both widgets respect the requested kind', async t => {
  wiki(t, { 霜星: enemy('enemy_1505_frstar', '霜星'), 双条目: operator + enemy('char_1502_crosly', '弑君者') + crowns });
  assert.equal((await resolveModelRef({ enemy: '霜星' })).charId, 'enemy_1505_frstar');
  assert.equal((await resolveModelRef({ enemy: '双条目' })).kind, 'enemy');
  assert.equal((await resolveModelRef({ character: '双条目' })).kind, 'char');
  await assert.rejects(resolveModelRef({ character: '霜星' }), /干员/);
});

test('missing pages, alternative title suffixes and search results cannot cross kinds', async t => {
  wiki(t, {
    '测试(敌人)': enemy('enemy_200_test', '测试'),
    '变体(干员)': operator,
    '变体(特殊)': enemy('enemy_201_alt', '变体'),
  }, ['变体(干员)', '变体(特殊)']);
  assert.equal((await resolveModelRef({ enemy: '测试' })).charId, 'enemy_200_test');
  assert.equal((await resolveModelRef({ enemy: '变体' })).charId, 'enemy_201_alt');
});

test('no substitution of an unrelated name or a non-enemy SPINEDATA widget', async t => {
  wiki(t, {
    弑君者: operator + enemy('char_1502_crosly', '弑君者'),
    弑君者小队: enemy('enemy_999_squad', '弑君者小队'),
  }, ['弑君者', '弑君者小队']);
  await assert.rejects(resolveModelRef({ enemy: '弑君者' }), /敌人/);
});

test('explicit IDs work without a name, conflicting types fail before any request', async t => {
  const urls = wiki(t, {});
  assert.equal((await resolveModelRef({ key: 'enemy_1505_frstar' })).kind, 'enemy');
  await assert.rejects(resolveModelRef({ enemy: '弑君者', key: 'char_1502_crosly' }), /敌人/);
  await assert.rejects(resolveModelRef({ character: '弑君者', key: 'enemy_1502_crowns' }), /干员/);
  await assert.rejects(resolveModelRef({ character: '弑君者（敌方）' }), /干员/);
  assert.deepEqual(urls, []);
});
