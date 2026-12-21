import 'server-only';
import sanitizeHtml from 'sanitize-html';

const linkifyBareUrls = (text: string, tagName: string) => {
  if (['code', 'pre', 'a', 'style'].includes(tagName)) return text;
  return text.replace(
    /(^|[\s([{])((?:https?:\/\/|www\.)[^\s<>"']+)/gi,
    (_match, prefix: string, rawUrl: string) => {
      const url = rawUrl.replace(/[.,!?;:)}\]]+$/g, '');
      const trailing = rawUrl.slice(url.length);
      const href = /^www\./i.test(url) ? `https://${url}` : url;
      return `${prefix}<a href="${href}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">${url}</a>${trailing}`;
    },
  );
};

// Classify structure, not the From address (which is untrusted). Err on the side of
// preserving sender formatting when the markup does not match a simple text editor.
function simpleTextStyles(html: string): boolean {
  for (const match of html.matchAll(/\bbgcolor\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    if (!/^(?:#fff(?:fff)?|white)$/i.test(match[1] ?? match[2] ?? match[3])) return false;
  }
  for (const match of html.matchAll(/\bstyle\s*=\s*["']([^"']*)["']/gi)) {
    for (const rule of match[1].split(';')) {
      if (!rule.trim()) continue;
      const parts = /^([\w-]+)\s*:\s*(.*?)\s*$/.exec(rule.trim());
      if (!parts) return false;
      const [, property, value] = parts;
      if (/^(?:font-family|font-size|margin-top|margin-bottom)$/i.test(property)) continue;
      if (/^display$/i.test(property) && /^inline-block$/i.test(value)) continue;
      if (/^width$/i.test(property) && /^98%$/i.test(value)) continue;
      if (/^color$/i.test(property) && /^(?:black|#000(?:000)?|rgb\(0,\s*0,\s*0\))$/i.test(value)) continue;
      if (/^background(?:-color)?$/i.test(property) && /^(?:white|#fff(?:fff)?|rgb\(255,\s*255,\s*255\)|transparent)$/i.test(value)) continue;
      return false;
    }
  }
  return true;
}

export function mailHtmlDisplayMode(html: string): 'normal' | 'designed' {
  const withoutReset = html.replace(/<style\b[^>]*>\s*p\s*\{\s*margin-top\s*:\s*0\s*;\s*margin-bottom\s*:\s*0\s*;?\s*\}\s*<\/style>/gi, '');
  const noLayout = !/<\s*(?:table|img|picture|svg|video|link|iframe)\b/i.test(withoutReset);
  const classes = [...withoutReset.matchAll(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)]
    .flatMap(match => (match[1] ?? match[2] ?? match[3]).split(/\s+/).filter(Boolean)
      .map(name => name.toLowerCase().replace(/^x_/, '')));
  const gmailTextClasses = new Set(['gmail_quote', 'gmail_quote_container', 'gmail_attr', 'gmail_signature', 'gmail_signature_prefix']);
  const outlookTextClasses = new Set(['elementtoproof', 'bodyfragment', 'plaintext']);
  const isKnownReplyClass = (name: string) => gmailTextClasses.has(name) || outlookTextClasses.has(name) || /^msg-?\d+$/.test(name);
  const hasOnlyReplyClasses = classes.every(isKnownReplyClass);
  const gmailContent = withoutReset
    .replace(/^\s*(?:<!doctype[^>]*>\s*)?(?:<html\b[^>]*>\s*)?(?:<head\b[^>]*>[\s\S]*?<\/head>\s*)?(?:<body\b[^>]*>\s*)?/i, '')
    .replace(/^\s*(?:<style\b[^>]*>[\s\S]*?<\/style>\s*)*/i, '');
  const startsAsGmailText = /^\s*<div\s+dir=["']?(?:ltr|auto)\b/i.test(gmailContent);
  if (noLayout && startsAsGmailText && hasOnlyReplyClasses && (classes.length > 0 || simpleTextStyles(withoutReset))) return 'normal';

  const hasGmailReplyClass = classes.some(name => gmailTextClasses.has(name) || /^msg-?\d+$/.test(name));
  const isMixedOutlookGmailText = classes.includes('elementtoproof') && hasGmailReplyClass && hasOnlyReplyClasses;
  if (noLayout && isMixedOutlookGmailText) return 'normal';

  const isOutlookText = classes.includes('elementtoproof') && hasOnlyReplyClasses;
  if (!isOutlookText || !noLayout || /<style\b/i.test(withoutReset)) return 'designed';
  return simpleTextStyles(withoutReset) ? 'normal' : 'designed';
}

// HTML is also isolated in a script-disabled, CSP-restricted iframe by the view.
export function sanitizeMailHtml(html: string, mode: 'normal' | 'designed' = mailHtmlDisplayMode(html)): string {
  return sanitizeHtml(html, {
    // CSS is kept only for designed mail, inside the isolated iframe. Never put
    // this result in the application's DOM or an iframe with scripts enabled.
    allowVulnerableTags: mode === 'designed',
    allowedTags: ['a', 'p', 'div', 'span', 'br', 'hr', 'strong', 'b', 'em', 'i', 'u', 's', 'blockquote',
      'pre', 'code', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'thead', 'tbody',
      'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col', 'img', 'sup', 'sub', 'center', 'font',
      ...(mode === 'designed' ? ['style', 'section', 'article'] : [])],
    allowedAttributes: {
      '*': mode === 'designed' ? ['style', 'dir', 'lang', 'align', 'class', 'bgcolor'] : ['dir', 'lang', 'align'],
      img: mode === 'designed' ? ['src', 'alt', 'title', 'width', 'height', 'referrerpolicy', 'loading'] : ['src', 'alt', 'title', 'width', 'height', 'referrerpolicy', 'loading', 'style'],
      a: ['href', 'title', 'target', 'rel', 'referrerpolicy'],
      img: ['src', 'alt', 'title', 'width', 'height', 'referrerpolicy', 'loading'],
      table: ['width', 'border', 'cellpadding', 'cellspacing', 'role'],
      td: ['width', 'height', 'colspan', 'rowspan', 'valign'], th: ['width', 'colspan', 'rowspan', 'scope'],
      col: ['width', 'span'],
      font: mode === 'designed' ? ['color', 'face', 'size'] : ['size'],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowedSchemesByTag: { img: ['http', 'https', 'cid'] },
    allowProtocolRelative: false,
    textFilter: linkifyBareUrls,
    allowedStyles: { '*': {
      color: [/^(?:#[a-f\d]{3,8}|[a-z]+|rgba?\([\d.,%\s]+\))$/i],
      'background-color': [/^(?:#[a-f\d]{3,8}|[a-z]+|rgba?\([\d.,%\s]+\))$/i],
      'font-size': [/^\d+(?:\.\d+)?(?:px|pt|em|rem|%)$/],
      'font-weight': [/^(?:normal|bold|[1-9]00)$/],
      'font-style': [/^(?:normal|italic|oblique)$/],
      'font-family': [/^[\w\s,.'"-]{1,150}$/],
      'line-height': [/^(?:normal|\d+(?:\.\d+)?(?:px|pt|em|rem|%))$/],
      display: [/^(?:block|inline|inline-block|table|table-row|table-cell|none|flex)$/],
      'text-align': [/^(?:left|right|center|justify)$/],
      'text-decoration': [/^(?:none|underline|line-through)$/],
      'white-space': [/^(?:normal|pre|pre-wrap|pre-line)$/],
      width: [/^(?:auto|\d+(?:\.\d+)?(?:px|pt|em|rem|%))$/],
      'max-width': [/^(?:none|\d+(?:\.\d+)?(?:px|pt|em|rem|%))$/],
      height: [/^(?:auto|\d+(?:\.\d+)?(?:px|pt|em|rem|%))$/],
      padding: [/^\d+(?:px|pt|em|rem|%)(?:\s+\d+(?:px|pt|em|rem|%)){0,3}$/],
      margin: [/^(?:auto|\d+(?:px|pt|em|rem|%))(?:\s+(?:auto|\d+(?:px|pt|em|rem|%))){0,3}$/],
      'border-collapse': [/^(?:collapse|separate)$/],
      background: [/^(?:#[a-f\d]{3,8}|[a-z]+|rgba?\([\d.,%\s]+\))$/i],
      'vertical-align': [/^(?:top|middle|bottom|baseline)$/],
    } },
    transformTags: {
      body: (_tag, attrs) => ({ tagName: 'div', attribs: mode === 'designed' ? attrs : {} }),
      a: (_tag, attrs) => ({ tagName: 'a', attribs: { ...attrs, target: '_blank', rel: 'noopener noreferrer', referrerpolicy: 'no-referrer' } }),
      img: (_tag, attrs) => ({ tagName: 'img', attribs: { ...attrs, loading: 'lazy', referrerpolicy: 'no-referrer' } }),
    },
  });
}
