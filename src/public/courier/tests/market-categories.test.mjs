import test from 'node:test';
import assert from 'node:assert/strict';
import { MARKET_CATEGORIES, categoryItems, categoryName, marketCategory } from '../entry/src/main/ets/model/MarketCategories.ts';

test('market categories group persisted AI decisions and retain older uncategorized entries', () => {
  assert.equal(new Set(MARKET_CATEGORIES.map(category => category.id)).size, 6);
  assert.ok(!MARKET_CATEGORIES.some(category=>['all','other'].includes(category.id)));
  const game = {name: '转盘', category: 'games'}, legacy = {name: '旧应用'};
  assert.equal(categoryName('games'), '游戏娱乐');
  assert.deepEqual(categoryItems([game, legacy], 'games'), [game]);
  assert.deepEqual(categoryItems([game, legacy], 'other'), [legacy]);
  assert.equal(marketCategory({category: 'invalid'}), 'other');
});

// Execute the owning page methods so navigation regressions are caught without a UI fixture.
test('category return follows its entry and detail preserves category and latest routes', async () => {
  const { readFileSync } = await import('node:fs');
  const { stripTypeScriptTypes } = await import('node:module');
  const pageSource = readFileSync(new URL('../entry/src/main/ets/pages/WorkspacePage.ets', import.meta.url), 'utf8');
  const methods = [
    pageSource.slice(pageSource.indexOf('  private back(): void'), pageSource.indexOf('  private searchList(): void')),
    pageSource.slice(pageSource.indexOf('  private selectCategory('), pageSource.indexOf('  private rememberScroll(): void'))
  ].join('\n');
  const Page = Function('return (' + stripTypeScriptTypes('class Page {' + methods + '}') + ')')();
  const requests = [];
  const page = Object.assign(new Page(), {
    paging: { reset() {} }, rememberScroll() {}, onLeaveCategory() {}, onCloseDetail() {},
    onRequest: (op, args) => requests.push({ op, args }), onSelect() {},
    categoryScroll: new Map(), pageKey: value => value, onPageOffset() {}
  });
  for (const origin of ['list', 'categories']) {
    page.page = origin;
    page.selectCategory('games');
    assert.equal(page.page, 'category');
    assert.equal(page.categoryReturn, origin);
    assert.deepEqual(requests.at(-1), { op: 'catalog.list', args: { category: 'games', limit: 20 } });
    page.choose({ id: 'wheel' });
    page.back();
    assert.equal(page.page, 'category');
    assert.equal(page.category, 'games');
    page.back();
    assert.equal(page.page, origin);
    assert.equal(page.category, '');
  }
  page.page = 'latest';
  page.choose({ id: 'wheel' });
  page.back();
  assert.equal(page.page, 'latest');
  page.back();
  assert.equal(page.page, 'list');
});

test('opening latest or rankings resets entry position without changing detail-return restoration', async () => {
  const { readFileSync } = await import('node:fs');
  const { stripTypeScriptTypes } = await import('node:module');
  const source = readFileSync(new URL('../entry/src/main/ets/pages/WorkspacePage.ets', import.meta.url), 'utf8');
  const method = source.slice(source.indexOf('  private openRanking('), source.indexOf('  private rankingChanged('));
  const Page = Function('return (' + stripTypeScriptTypes('class Page {' + method + '}') + ')')();
  const offsets = new Map([['latest', 4500], ['ranking', 2400]]);
  const calls = [];
  const page = Object.assign(new Page(), {
    rememberScroll() {}, paging: { reset() {} }, pageKey: value => value,
    onPageOffset: (key, value) => offsets.set(key, value),
    libraryScroller: { scrollTo() {} }, onRequest: (op, args) => calls.push(args)
  });
  page.openRanking('recent');
  assert.equal(page.page, 'latest');
  assert.equal(offsets.get('latest'), 0);
  assert.equal(offsets.get('ranking'), 2400);
  assert.deepEqual(calls.at(-1), { metric: 'recent', limit: 20 });
  page.openRanking('stars');
  assert.equal(page.page, 'ranking');
  assert.equal(offsets.get('ranking'), 0);
});
