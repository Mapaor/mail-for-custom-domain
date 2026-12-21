import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const ts = require('typescript');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function loadTsx(path, dependencies = {}) {
  const source = readFileSync(join(root, path), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  const loaded = { exports: {} };
  const localRequire = (name) => dependencies[name] ?? require(name);
  new Function('require', 'module', 'exports', outputText)(localRequire, loaded, loaded.exports);
  return loaded.exports;
}

const context = loadTsx('src/contexts/AppearanceContext.tsx');
const { default: AppIcon } = loadTsx('src/components/AppIcon.tsx', {
  '@/contexts/AppearanceContext': context,
});
const { default: ConversationRow } = loadTsx('src/components/ConversationRow.tsx', {
  '@/components/AppIcon': { default: AppIcon },
});
const { default: MailHtmlFrame, renderMailHtmlWithInlineImages } = loadTsx('src/components/MailHtmlFrame.tsx');
const { renderPlainTextWithLinks } = loadTsx('src/components/MailboxView.tsx', {
  '@/components/Header': { default: () => null },
  '@/components/AppIcon': { default: () => null },
  '@/components/ConversationRow': { default: () => null },
  '@/contexts/AppearanceContext': { useAppearance: () => ({ appearance: 'default' }) },
  '@/contexts/ThemeContext': { useTheme: () => ({ toggleTheme: () => {} }) },
  '@/components/MailHtmlFrame': { default: MailHtmlFrame },
});

function render(appearance, props) {
  return renderToStaticMarkup(React.createElement(context.AppearanceProvider, { appearance },
    React.createElement(AppIcon, props)));
}

const row = {
  id: 'conversation-1', subject: 'Project update', activity_at: '2026-01-02T03:04:05Z',
  message_count: 3, unread_count: 2, is_pinned: true, is_starred: true, is_priority: true,
};
const labels = {
  sender: 'Alice', date: 'yesterday', messages: '3 messages', unread: '2 unread',
  pinned: 'Pinned', starred: 'Starred', priority: 'Priority', preview: 'See you soon',
};

function renderRow(appearance, overrides = {}, active = false) {
  return renderToStaticMarkup(React.createElement(context.AppearanceProvider, { appearance },
    React.createElement(ConversationRow, {
      row: { ...row, ...overrides }, labels, active, appearance, onOpen: () => {},
    })));
}

test('inline CID images resolve consistently across CID casing and content-type parameters', () => {
  const originalParser = globalThis.DOMParser;
  class FakeParser {
    parseFromString() {
      const image = { src: 'cid:Logo%40Example.TEST', removed: false,
        getAttribute(name) { return name === 'src' ? this.src : null; },
        setAttribute(name, value) { if (name === 'src') this.src = value; },
        removeAttribute(name) { if (name === 'src') this.removed = true; } };
      const body = { get innerHTML() { return `<img src="${image.src}">`; } };
      return { head: { querySelectorAll: () => [] }, body,
        querySelectorAll: selector => selector === 'img' ? [image] : [], image };
    }
  }
  globalThis.DOMParser = FakeParser;
  try {
    const emailId = '11111111-1111-4111-8111-111111111111';
    const attachmentId = '22222222-2222-4222-8222-222222222222';
    const document = new FakeParser().parseFromString();
    const html = renderMailHtmlWithInlineImages({ id: emailId,
      html_body: '<img src="cid:Logo%40Example.TEST">', attachments: [
        { id: attachmentId, content_id: '<logo@example.test>', content_type: 'IMAGE/PNG; name=logo.png', disposition: 'inline' },
      ] });
    assert.equal(document.image.src, `cid:Logo%40Example.TEST`);
    assert.match(html, new RegExp(`/api/mail/attachments/${attachmentId}\\?emailId=${emailId}&inline=1`));
  } finally { globalThis.DOMParser = originalParser; }
});

test('plain-text email links render safely with the theme link color', () => {
  const markup = renderToStaticMarkup(React.createElement('p', null,
    renderPlainTextWithLinks('See https://example.com/path, then www.example.org.')));
  assert.match(markup, /See <a href="https:\/\/example\.com\/path" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"/);
  assert.match(markup, /https:\/\/example\.com\/path<\/a>, then <a href="https:\/\/www\.example\.org"/);
  assert.match(markup, /www\.example\.org<\/a>\./);
  const source = readFileSync(join(root, 'src/components/MailboxView.tsx'), 'utf8');
  assert.match(source, /renderPlainTextWithLinks\(message\.html_body \|\| message\.body\)/);
});

test('normal HTML matches the surrounding message surface behind the isolated iframe', () => {
  const defaultCss = readFileSync(join(root, 'src/app/appearances/default.css'), 'utf8');
  assert.match(defaultCss, /--mail-message-background:\s*var\(--appearance-surface\)/);
  const mailbox = readFileSync(join(root, 'src/components/MailboxView.tsx'), 'utf8');
  assert.match(mailbox, /<article[^>]*className="bg-surface last:flex-1"/);
  for (const theme of ['default', 'harbor', 'linen', 'slate', 'writer']) {
    const css = readFileSync(join(root, `src/app/appearances/${theme}.css`), 'utf8');
    assert.equal((css.match(/--appearance-surface:/g) ?? []).length, 2, `${theme} needs light and dark surface colors`);
  }
  const email = { id: 'message', html_body: '<div dir="ltr">Hello</div>', html_display_mode: 'normal', attachments: [] };
  const normal = renderToStaticMarkup(React.createElement(MailHtmlFrame, { email, title: 'Message' }));
  assert.match(normal, /background-color:var\(--mail-message-background, var\(--appearance-surface, #fff\)\)/);
  assert.match(normal, /html,body\{background-color:transparent!important/);
  assert.match(normal, /a,a:link,a:visited\{color:#2563eb!important;text-decoration:underline!important/);
  const frameSource = readFileSync(join(root, 'src/components/MailHtmlFrame.tsx'), 'utf8');
  assert.match(frameSource, /getComputedStyle\(root\)\.getPropertyValue\('--appearance-mail-link'\)/);
  for (const theme of ['harbor', 'writer']) {
    const css = readFileSync(join(root, `src/app/appearances/${theme}.css`), 'utf8');
    assert.match(css, /--appearance-mail-link:\s*#[a-f\d]{6};/i, `${theme} defines its light mail link color`);
    assert.match(css, /:root\.dark\[data-appearance=.*?--appearance-mail-link:\s*#[a-f\d]{6};/is, `${theme} defines its dark mail link color`);
  }
  const designed = renderToStaticMarkup(React.createElement(MailHtmlFrame, {
    email: { ...email, html_display_mode: 'designed' }, title: 'Designed message',
  }));
  assert.match(designed, /background-color:#fff/);
  assert.match(designed, /html,body\{background-color:#fff!important/);
});

test('conversation row keeps distinct default, linen, and slate hierarchies with shared labels', () => {
  const classic = renderRow('default');
  const linen = renderRow('linen');
  const slate = renderRow('slate');
  for (const markup of [classic, linen, slate]) {
    assert.match(markup, /^<button type="button"/);
    for (const text of [labels.sender, labels.date, labels.messages, labels.unread,
      labels.preview, row.subject]) assert.ok(markup.includes(text), text);
    assert.match(markup, /dateTime="2026-01-02T03:04:05Z"/i);
  }
  assert.match(classic, /border-l-4/);
  assert.doesNotMatch(classic, /appearance-mail-row--|appearance-mail-status|aria-current=/);
  assert.match(classic, /<div class="flex items-start gap-3"/);
  assert.ok(classic.indexOf('Alice') < classic.indexOf('Project update'));
  assert.match(linen, /appearance-mail-row--linen/);
  assert.ok(linen.indexOf('Project update') < linen.indexOf('Alice'));
  assert.match(linen, /appearance-mail-meta mt-2 flex/);
  assert.match(slate, /appearance-mail-row--slate/);
  assert.ok(slate.indexOf('Alice') < slate.indexOf('Project update'));
  assert.match(slate, /appearance-mail-meta grid/);
  assert.match(linen, /appearance-mail-status/);
  assert.match(slate, /appearance-mail-status/);
  assert.notEqual(linen, slate);
});

test('conversation row keeps selected, read, and status icon semantics', () => {
  for (const appearance of ['default', 'linen', 'slate']) {
    const selected = renderRow(appearance, {}, true);
    const read = renderRow(appearance, {
      message_count: 1, unread_count: 0, is_pinned: false, is_starred: false, is_priority: false,
    });
    for (const label of [labels.pinned, labels.starred, labels.priority]) {
      assert.match(selected, new RegExp(`aria-label="${label}"`));
      assert.doesNotMatch(read, new RegExp(`aria-label="${label}"`));
    }
    assert.match(selected, /lucide-mail/);
    assert.match(read, /lucide-mail-open/);
    assert.doesNotMatch(read, /3 messages|2 unread|appearance-mail-status/);
    if (appearance === 'default') {
      assert.match(selected, /border-l-accent bg-accent-soft/);
      assert.doesNotMatch(selected, /aria-current=/);
    } else {
      assert.match(selected, /aria-current="true"/);
      assert.doesNotMatch(read, /aria-current=/);
      assert.match(selected, /aria-hidden="true"/);
    }
  }
});

test('conversation row opens the same id for every appearance', () => {
  for (const appearance of ['default', 'slate', 'linen', 'harbor', 'writer']) {
    const opened = [];
    const button = ConversationRow({ row, active: false, appearance, labels,
      onOpen: id => opened.push(id) });
    assert.equal(button.type, 'button');
    button.props.onClick();
    assert.deepEqual(opened, [row.id]);
  }
});

test('appearance hook requires the server-provided context', () => {
  assert.throws(() => renderToStaticMarkup(React.createElement(AppIcon, { name: 'inbox' })),
    /useAppearance must be used within an AppearanceProvider/);
  const Probe = () => React.createElement('span', null, context.useAppearance().appearance);
  assert.equal(renderToStaticMarkup(React.createElement(context.AppearanceProvider, { appearance: 'harbor' },
    React.createElement(Probe))), '<span>harbor</span>');
});

test('every semantic name has a default icon and forwards SVG accessibility and active-state props', () => {
  const names = ['inbox', 'sent', 'compose', 'search', 'settings', 'aliases', 'users', 'monitor',
    'trash', 'archived', 'starred', 'sendStatus', 'menu', 'close', 'signOut', 'chevronRight',
    'chevronDown', 'mail', 'mailOpen', 'star', 'priority', 'pin', 'reply', 'replyAll', 'refresh',
    'themeDark', 'themeLight', 'actions', 'back', 'archive', 'restore', 'delete', 'forward',
    'attachment', 'download', 'notification', 'expand', 'collapse'];
  for (const name of names) {
    assert.match(render('default', { name }), /<svg\b/, name);
  }
});

test('presets change silhouettes and fall back to the default for unmapped names', () => {
  assert.match(render('default', { name: 'inbox' }), /lucide-inbox/);
  assert.match(render('slate', { name: 'inbox' }), /lucide-mails/);
  assert.equal(render('default', { name: 'star' }), render('writer', { name: 'star' }));
  assert.equal(render('default', { name: 'priority' }), render('linen', { name: 'priority' }));
});

test('local preset icons use distinct shapes and forward SVG, labeling, and fill props', () => {
  const linen = render('linen', { name: 'compose', size: 20, color: 'rebeccapurple',
    strokeWidth: 3, className: 'fill-current editorial', fill: 'currentColor',
    'aria-label': 'Compose message', 'data-testid': 'compose-icon' });
  assert.match(linen, /class="app-icon fill-current editorial"/);
  assert.match(linen, /role="img"/);
  assert.match(linen, /aria-label="Compose message"/);
  assert.match(linen, /data-testid="compose-icon"/);
  assert.match(linen, /width="20" height="20"/);
  assert.match(linen, /stroke="rebeccapurple" stroke-width="3"/);
  assert.match(linen, /fill="currentColor"/);
  assert.match(linen, /m14 7 5-5 3 3-5 5-4 1z/);
  assert.doesNotMatch(linen, /lucide-/);


  const slate = render('slate', { name: 'monitor', 'aria-labelledby': 'monitor-title' });
  assert.match(slate, /role="img"/);
  assert.match(slate, /aria-labelledby="monitor-title"/);
  assert.match(slate, /M3 9h18M3 15h18M9 3v18/);
  assert.doesNotMatch(slate, /lucide-/);
  assert.match(render('default', { name: 'monitor' }), /lucide-activity/);
});
