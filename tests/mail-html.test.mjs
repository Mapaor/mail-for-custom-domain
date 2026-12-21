import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const filename = fileURLToPath(new URL('../src/lib/mail/sanitize.ts', import.meta.url));
const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  fileName: filename,
});
const exports = {};
vm.runInNewContext(outputText, { exports, require: name => name === 'server-only' ? {} : require(name) });
const { mailHtmlDisplayMode, sanitizeMailHtml } = exports;

test('plain Gmail HTML uses app typography, including in dark mode', () => {
  const html = '<div dir="ltr">Hi from Gmail, let&#39;s see.<br><a href="https://example.org">Link</a></div>';
  assert.equal(mailHtmlDisplayMode(html), 'normal');
  assert.match(sanitizeMailHtml(html), /Hi from Gmail/);
  assert.doesNotMatch(sanitizeMailHtml(html), /style=|class=/);

  const bareUrl = sanitizeMailHtml('<div dir="ltr">See https://example.com/path?q=mail, thanks</div>');
  assert.match(bareUrl, /See <a href="https:\/\/example\.com\/path\?q=mail" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">https:\/\/example\.com\/path\?q=mail<\/a>, thanks/);
  assert.match(sanitizeMailHtml('<div dir="ltr">www.example.com</div>'), /<a href="https:\/\/www\.example\.com" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">/);
  assert.match(sanitizeMailHtml('<div dir="ltr"><code>https:\/\/example.com</code></div>'), /<code>https:\/\/example\.com<\/code>/);

  const gmailAutoDirection = '<div dir="auto">Aviam si reps aquest correu.</div>';
  assert.equal(mailHtmlDisplayMode(gmailAutoDirection), 'normal');
  assert.match(sanitizeMailHtml(gmailAutoDirection), /Aviam si reps aquest correu/);

  const gmailReply = `<style>.gmail_quote{background:#fff}</style><div dir="ltr">Sí que funciona, salutacions!</div><br>
    <div class="gmail_quote gmail_quote_container" style="background-color:#fff"><div dir="ltr" class="gmail_attr">Missatge anterior:<br></div>
    <blockquote class="gmail_quote"><div class="msg-1888598959544227099"><div class="msg7263800472951980148"><div dir="ltr">Ara anem a enviar a mails de gmail.</div></div></div></blockquote></div>`;
  assert.equal(mailHtmlDisplayMode(gmailReply), 'normal');
  assert.match(sanitizeMailHtml(gmailReply), /Missatge anterior/);
  assert.doesNotMatch(sanitizeMailHtml(gmailReply), /class=/);
});

test('plain Outlook HTML discards fixed colors but keeps disclaimer hierarchy', () => {
  const html = `<html><head><meta charset="iso-8859-1"><style type="text/css" style="display:none;"> P {margin-top:0;margin-bottom:0;} </style></head>
    <body dir="ltr"><div class="elementToProof" style="font-family: Aptos, Calibri, sans-serif; font-size: 12pt; color: rgb(0, 0, 0);">Hi from Outlook</div>
    <br><font color="#999999" size="1" face="Arial">Disclaimer</font><p></p></body></html>`;
  assert.equal(mailHtmlDisplayMode(html), 'normal');
  const result = sanitizeMailHtml(html);
  assert.match(result, /Hi from Outlook/);
  assert.match(result, /<font size="1">Disclaimer<\/font>/);
  assert.doesNotMatch(result, /Aptos|#999999|style=|elementToProof/);
});

test('plain Outlook replies with known quote wrappers and divider remain themed', () => {
  const html = `<style style="display:none;"> P {margin-top:0;margin-bottom:0;} </style>
    <div dir="ltr"><div class="elementToProof" style="font-family:Aptos, Calibri, sans-serif;font-size:12pt;color:rgb(0, 0, 0)">Reply</div>
    <div></div><hr style="display:inline-block;width:98%">
    <div dir="ltr"><font face="Calibri, sans-serif" style="font-size:11pt" color="#000000"><b>From:</b> sender@example.test</font></div>
    <div class="BodyFragment"><font size="2"><span style="font-size:11pt"><div class="PlainText">Quoted plain text<br>Line two</div></span></font></div></div>`;
  assert.equal(mailHtmlDisplayMode(html), 'normal');
  const result = sanitizeMailHtml(html);
  assert.match(result, /Reply/);
  assert.match(result, /Quoted plain text/);
  assert.doesNotMatch(result, /<style|class=|style=|#000000|Aptos/);
});

test('mixed Outlook and Gmail plain-text replies remain themed', () => {
  const html = `
    <style>.x_gmail_quote{background:#fff}</style>
    <style style="display:none;"> P {margin-top:0;margin-bottom:0;} </style>
    <div dir="ltr"><div class="elementToProof" style="font-family:Aptos, Calibri, sans-serif;font-size:12pt;color:rgb(0,0,0)">Genial, anem parlant!</div>
    <div class="x_gmail_quote x_gmail_quote_container"><div class="x_gmail_attr">Missatge anterior:</div>
    <blockquote class="x_gmail_quote"><div class="x_msg7263800472951980148"><div dir="ltr">Quoted plain text</div></div></blockquote></div></div>`;
  assert.equal(mailHtmlDisplayMode(html), 'normal');
  const result = sanitizeMailHtml(html);
  assert.match(result, /Genial, anem parlant/);
  assert.match(result, /Quoted plain text/);
  assert.doesNotMatch(result, /<style|class=|style=|Aptos/);
});

test('mixed Outlook/Gmail wrappers tolerate leftover presentation-only style blocks', () => {
  const html = `<style>.x_gmail_quote{background:#fff}</style>
    <div class="elementToProof">Reply</div>
    <div class="x_gmail_quote x_gmail_quote_container"><div class="x_gmail_attr">Earlier message</div>
    <blockquote class="x_gmail_quote"><div class="x_msg7263800472951980148">Quoted text</div></blockquote></div>`;
  assert.equal(mailHtmlDisplayMode(html), 'normal');
  const result = sanitizeMailHtml(html);
  assert.match(result, /Reply/);
  assert.match(result, /Quoted text/);
  assert.doesNotMatch(result, /<style|class=/);
});

test('designed mail keeps background, CSS classes and legacy font styling', () => {
  const html = '<html><head><style>.hero{color:#fff;background:#123456}</style></head><body bgcolor="#123456"><div class="hero" style="font-family: Arial; line-height: 1.5em">Hello</div><font color="red">Offer</font></body></html>';
  assert.equal(mailHtmlDisplayMode(html), 'designed');
  const result = sanitizeMailHtml(html);
  assert.match(result, /<style>\.hero\{color:#fff;background:#123456\}<\/style>/);
  assert.match(result, /bgcolor="#123456"/);
  assert.match(result, /class="hero"/);
  assert.match(result, /font-family:Arial/);
  assert.match(result, /<font color="red">Offer<\/font>/);
});

test('HTML sanitizer removes executable markup and dangerous URLs in both modes', () => {
  for (const html of ['<div dir="ltr">Hi<script>alert(1)</script><a href="javascript:alert(1)" onclick="alert(1)">Click</a></div>',
    '<html><head><style>.x{color:red}</style></head><body><div class="x">Hi<script>alert(1)</script><img src="javascript:alert(1)" onerror="alert(1)"><a href="javascript:alert(1)">Click</a></div></body></html>']) {
    const result = sanitizeMailHtml(html);
    assert.match(result, /Hi/);
    assert.doesNotMatch(result, /<script|alert\(1\)|javascript:|onclick|onerror/i);
  }
});

test('white-background plain messages are themed, but branded ones are not', () => {
  const gmail = '<div dir="ltr" style="background-color: white; color: rgb(0, 0, 0)">Plain Gmail</div>';
  const outlook = '<html><body bgcolor="#ffffff"><div class="elementToProof" style="background-color:#fff;color:black">Plain Outlook</div></body></html>';
  for (const html of [gmail, outlook]) {
    assert.equal(mailHtmlDisplayMode(html), 'normal');
    assert.doesNotMatch(sanitizeMailHtml(html), /background-color|bgcolor|color:/);
  }
  assert.equal(mailHtmlDisplayMode('<div dir="ltr" style="background:navy;color:white">Brand</div>'), 'designed');
  assert.equal(mailHtmlDisplayMode('<div dir="ltr"><table><tr><td>Promo</td></tr></table></div>'), 'designed');
  assert.equal(mailHtmlDisplayMode('<div class="elementToProof" style="background-color:red">Promo</div>'), 'designed');
});
