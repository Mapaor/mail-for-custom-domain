import 'server-only';
import sanitizeHtml from 'sanitize-html';

// Message HTML is also isolated in a script-disabled iframe by the view.
export function sanitizeMailHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: ['a', 'p', 'div', 'span', 'br', 'hr', 'strong', 'b', 'em', 'i', 'u', 's', 'blockquote',
      'pre', 'code', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'thead', 'tbody',
      'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col', 'img', 'sup', 'sub', 'center'],
    allowedAttributes: {
      '*': ['style', 'dir', 'lang', 'align'],
      a: ['href', 'title', 'target', 'rel', 'referrerpolicy'],
      img: ['src', 'alt', 'title', 'width', 'height', 'referrerpolicy', 'loading'],
      table: ['width', 'border', 'cellpadding', 'cellspacing', 'role'],
      td: ['width', 'height', 'colspan', 'rowspan', 'valign'], th: ['width', 'colspan', 'rowspan', 'scope'],
      col: ['width', 'span'],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowedSchemesByTag: { img: ['http', 'https', 'cid'] },
    allowProtocolRelative: false,
    allowedStyles: { '*': {
      color: [/^(?:#[a-f\d]{3,8}|[a-z]+|rgba?\([\d.,%\s]+\))$/i],
      'background-color': [/^(?:#[a-f\d]{3,8}|[a-z]+|rgba?\([\d.,%\s]+\))$/i],
      'font-size': [/^\d+(?:\.\d+)?(?:px|pt|em|rem|%)$/],
      'font-weight': [/^(?:normal|bold|[1-9]00)$/],
      'font-style': [/^(?:normal|italic|oblique)$/],
      'text-align': [/^(?:left|right|center|justify)$/],
      'text-decoration': [/^(?:none|underline|line-through)$/],
      'white-space': [/^(?:normal|pre|pre-wrap|pre-line)$/],
      width: [/^(?:auto|\d+(?:\.\d+)?(?:px|pt|em|rem|%))$/],
      'max-width': [/^(?:none|\d+(?:\.\d+)?(?:px|pt|em|rem|%))$/],
      height: [/^(?:auto|\d+(?:\.\d+)?(?:px|pt|em|rem|%))$/],
      padding: [/^\d+(?:px|pt|em|rem|%)(?:\s+\d+(?:px|pt|em|rem|%)){0,3}$/],
      margin: [/^(?:auto|\d+(?:px|pt|em|rem|%))(?:\s+(?:auto|\d+(?:px|pt|em|rem|%))){0,3}$/],
      'border-collapse': [/^(?:collapse|separate)$/],
      'vertical-align': [/^(?:top|middle|bottom|baseline)$/],
    } },
    transformTags: {
      a: (_tag, attrs) => ({ tagName: 'a', attribs: { ...attrs, target: '_blank', rel: 'noopener noreferrer', referrerpolicy: 'no-referrer' } }),
      img: (_tag, attrs) => ({ tagName: 'img', attribs: { ...attrs, loading: 'lazy', referrerpolicy: 'no-referrer' } }),
    },
  });
}
