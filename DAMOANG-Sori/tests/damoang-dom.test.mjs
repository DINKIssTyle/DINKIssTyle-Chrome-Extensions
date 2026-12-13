import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { parseHTML } from 'linkedom';

const require = createRequire(import.meta.url);
const D = require('../content/damoang-dom.js');
const load = name => parseHTML(fs.readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8')).document;

test('pageInfo', () => {
  assert.deepEqual(D.pageInfo('https://damoang.net/free/7904329'), { type: 'post', slug: 'free', postId: '7904329', page: 1 });
  assert.equal(D.pageInfo('https://damoang.net/free?page=3').page, 3);
  assert.equal(D.pageInfo('https://damoang.net/free').type, 'list');
});

test('list page: 24 regular rows, notices excluded', () => {
  const doc = load('list-free.html');
  const posts = D.listPosts(doc, 'https://damoang.net/free');
  assert.equal(posts.length, 24);
  assert.deepEqual(
    { id: posts[0].id, title: posts[0].title, author: posts[0].author, commentCount: posts[0].commentCount, read: posts[0].read },
    { id: '7904447', title: '진짜 미쳐돌아가네요.', author: '커피한잔1', commentCount: 6, read: true });
  assert.equal(posts[1].read, false);
  assert.equal(D.boardName(doc, 'free'), '자유게시판');
  assert.equal(D.pageInfo('https://damoang.net/free', doc).type, 'list');
  assert.ok(!posts.some(p => p.id === '7893877'));
});

test('pagination', () => {
  const doc = load('list-free.html');
  const pg = D.pagination(doc);
  assert.equal(pg.current, 1);
  assert.equal(pg.hasNext, true);
  assert.equal(D.findPageButton(doc, 2).textContent.trim(), '2');
});

test('post page extraction', () => {
  const doc = load('post-free-7904329.html');
  const post = D.extractPost(doc, 'https://damoang.net/free/7904329', { maxComments: 30 });
  assert.equal(post.title, '집에 IOT시스템 구성 마쳤네요');
  assert.equal(post.author, '헤스티아');
  assert.equal(post.board, '자유게시판');
  assert.match(post.date, /2026년 12월 13일/);
  assert.deepEqual(post.blocks.map(b => b.type), ['image', 'text', 'text']);
  assert.match(post.blocks[1].text, /Fail Over/);
  assert.equal(post.commentsDeclared, 15);
  assert.equal(post.comments.length, 15);
  assert.deepEqual(post.comments.slice(0, 5).map(c => c.depth), [0, 1, 2, 0, 1]);
  assert.equal(post.comments[0].author, '심이');
  assert.equal(post.comments[0].text, '세컨 하우스가 있으시다니 부자시다~~~');
});

test('comment limit and replies option', () => {
  const doc = load('post-free-7904329.html');
  const url = 'https://damoang.net/free/7904329';
  assert.equal(D.extractPost(doc, url, { maxComments: 3 }).comments.length, 3);
  assert.equal(D.extractPost(doc, url, { maxComments: 0 }).comments.length, 0);
  assert.ok(D.extractPost(doc, url, { maxComments: 50, includeReplies: false }).comments.every(c => c.depth === 0));
});

test('nextTarget moves to the following row, then to the next page', () => {
  const doc = load('post-free-7904329.html');
  const base = 'https://damoang.net/free/7904329';
  assert.equal(D.nextTarget(doc, '7904329', { baseUrl: base }).post.id, '7904322');
  assert.equal(D.nextTarget(doc, '7904329', { baseUrl: base, visited: ['7904322'] }).post.id, '7904309');
  const last = D.nextTarget(doc, '7904172', { baseUrl: base });
  assert.equal(last.type, 'nextPage');
  assert.equal(last.page, 2);
  // skipRead skips dimmed rows
  const list = load('list-free.html');
  assert.equal(D.nextTarget(list, null, { skipRead: true, baseUrl: base }).post.id, '7904427');
});

test('pagination stops at the final page instead of inventing another page', () => {
  const { document } = parseHTML('<div><button aria-label="첫 페이지">처음</button><button aria-current="page">3</button><button disabled>다음</button></div>');
  assert.equal(D.pagination(document).hasNext, false);
});

test('pagination uses the next-group button when the next number is not visible', () => {
  const { document } = parseHTML('<div><button aria-label="첫 페이지">처음</button><button aria-current="page">10</button><button>다음</button></div>');
  assert.equal(D.findPageButton(document, 11).textContent, '다음');
});


test('comment extraction recognizes the post-author badge from the real HTML', () => {
  const post = D.extractPost(load('post-free-7904329.html'), 'https://damoang.net/free/7904329');
  const authorComments = post.comments.filter(c => c.isPostAuthor);
  assert.ok(authorComments.length > 0);
  assert.ok(authorComments.every(c => c.author === post.author));
  assert.equal(post.comments[0].isPostAuthor, false);
});

test('the word author in comment text is not treated as an author badge', () => {
  const { document } = parseHTML('<div id="comments"><li class="comment-item" id="c_1"><button data-dropdown-menu-trigger>방문자</button><div class="comment-body"><span>작성자</span></div></li></div>');
  assert.equal(D.comments(document).items[0].isPostAuthor, false);
});

test('body images retain their source and original pixel dimensions for VLM filtering', () => {
  const post = D.extractPost(load('post-free-7904329.html'), 'https://damoang.net/free/7904329');
  const image = post.blocks.find(b => b.type === 'image');
  assert.match(image.src, /612f3fc\.png/);
  assert.equal(image.width, 2720);
  assert.equal(image.height, 1530);
});
