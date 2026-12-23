'use client';

import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import Link from '@tiptap/extension-link';
import Image from '@tiptap/extension-image';
import { Markdown } from '@tiptap/markdown';
import TextAlign from '@tiptap/extension-text-align';
import Color from '@tiptap/extension-color';
import Highlight from '@tiptap/extension-highlight';
import { TextStyle } from '@tiptap/extension-text-style';
import { DOMSerializer } from '@tiptap/pm/model';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { AlignCenter, AlignLeft, AlignRight, Bold, Braces, CaseSensitive, CircleMinus, CircleOff, CirclePlus, Code2, Heading1, Heading2, Heading3, Image as ImageIcon, Italic, Link as LinkIcon, List, ListOrdered, MessageSquareQuote, PaintBucket, Redo2, RotateCcw, SquareAxisHorizontal, Strikethrough, Type, Underline as UnderlineIcon, Undo2 } from 'lucide-react';

type ComposeRichTextEditorProps = {
  value: string;
  onChangeAction: (value: string) => void;
  disabled?: boolean;
  label: string;
};

type ColorPopup = 'text' | 'highlight';

const DEFAULT_TEXT_RECENT_COLORS = ['#000000', '#1C1C1C', '#383838', '#555555', '#717171', '#8E8E8E', '#AAAAAA', '#C7C7C7', '#E3E3E3', '#FFFFFF'];
const DEFAULT_HIGHLIGHT_RECENT_COLORS = [...DEFAULT_TEXT_RECENT_COLORS].reverse();
const TEXT_COLOR_STORAGE_KEY = 'compose-editor-text-colors';
const HIGHLIGHT_COLOR_STORAGE_KEY = 'compose-editor-highlight-colors';
const NOTION_COLORS = {
  light: [
    { name: 'Default', text: '#37352f', background: '#ffffff' },
    { name: 'Gray', text: '#787774', background: '#f1f1ef' },
    { name: 'Brown', text: '#9f6b53', background: '#f4eeee' },
    { name: 'Orange', text: '#d9730d', background: '#faebdd' },
    { name: 'Yellow', text: '#cb912f', background: '#fbf3db' },
    { name: 'Green', text: '#448361', background: '#edf3ec' },
    { name: 'Blue', text: '#337ea9', background: '#e7f3f8' },
    { name: 'Purple', text: '#9065b0', background: '#f6f3f9' },
    { name: 'Pink', text: '#c14c8a', background: '#faf1f5' },
    { name: 'Red', text: '#d44c47', background: '#fdebec' },
  ],
  dark: [
    { name: 'Default', text: '#ffffff', background: '#191919' },
    { name: 'Gray', text: '#9b9b9b', background: '#2f2f2f' },
    { name: 'Brown', text: '#ba856f', background: '#4a3228' },
    { name: 'Orange', text: '#ffa344', background: '#5c3b23' },
    { name: 'Yellow', text: '#ffdc49', background: '#564328' },
    { name: 'Green', text: '#4dab9a', background: '#243d30' },
    { name: 'Blue', text: '#529cca', background: '#143a4e' },
    { name: 'Purple', text: '#9a6bb0', background: '#3c2d49' },
    { name: 'Pink', text: '#e255a1', background: '#4e2c3c' },
    { name: 'Red', text: '#ff7369', background: '#5c2b29' },
  ],
};
const isSupportedColor = (color: unknown): color is string => typeof color === 'string' && (
  /^#[\da-f]{6}$/i.test(color) || /^rgba?\(\s*(?:25[0-5]|2[0-4]\d|1?\d?\d)\s*,\s*(?:25[0-5]|2[0-4]\d|1?\d?\d)\s*,\s*(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\s*,\s*(?:0(?:\.\d+)?|1(?:\.0+)?))?\s*\)$/i.test(color)
);

function readRecentColors(key: string, defaults: string[]) {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) || 'null');
    if (Array.isArray(stored)) {
      const valid = stored.filter(isSupportedColor);
      return [...valid, ...defaults.filter(color => !valid.some(item => item.toLowerCase() === color.toLowerCase()))].slice(0, 10);
    }
  } catch {
    // Storage may be unavailable or contain invalid JSON.
  }
  return defaults;
}

type ToolbarAction = {
  id: string;
  label: string;
  icon: typeof AlignCenter;
  active?: boolean;
  disabled?: boolean;
  run: () => void;
};


export default function ComposeRichTextEditor({ value, onChangeAction, disabled = false, label }: ComposeRichTextEditorProps) {
  const t = useTranslations('Mail.compose.editorToolbar');
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const [linkError, setLinkError] = useState('');
  const [imageDialogOpen, setImageDialogOpen] = useState(false);
  const [imageUrl, setImageUrl] = useState('');
  const [imageAlt, setImageAlt] = useState('');
  const [imageWidth, setImageWidth] = useState('100');
  const [imageError, setImageError] = useState('');
  const [alignmentVersion, setAlignmentVersion] = useState(0);
  const [showMoreTools, setShowMoreTools] = useState(false);
  const [colorPopup, setColorPopup] = useState<ColorPopup | null>(null);
  const [recentTextColors, setRecentTextColors] = useState(DEFAULT_TEXT_RECENT_COLORS);
  const [recentHighlightColors, setRecentHighlightColors] = useState(DEFAULT_HIGHLIGHT_RECENT_COLORS);
  const colorPickerRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setRecentTextColors(readRecentColors(TEXT_COLOR_STORAGE_KEY, DEFAULT_TEXT_RECENT_COLORS));
    setRecentHighlightColors(readRecentColors(HIGHLIGHT_COLOR_STORAGE_KEY, DEFAULT_HIGHLIGHT_RECENT_COLORS));
  }, []);

  useEffect(() => {
    if (!colorPopup) return;
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (event.target instanceof Element && !event.target.closest('[data-color-popover]')) setColorPopup(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setColorPopup(null);
    };
    document.addEventListener('pointerdown', closeOnOutsideClick);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [colorPopup]);

  const editorRef = useRef<ReturnType<typeof useEditor>>(null);
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({ link: false }),
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      TextStyle,
      Color,
      Highlight.configure({ multicolor: true }),
      Underline,
      Link.configure({ openOnClick: false, autolink: true, defaultProtocol: 'https' }),
      Image.extend({
        addAttributes() {
          return {
            ...this.parent?.(),
            width: {
              default: 100,
              parseHTML: element => Number.parseInt(element.getAttribute('width') || '100', 10),
              renderHTML: attributes => ({ width: `${attributes.width}%` }),
            },
          };
        },
      }).configure({ inline: false, allowBase64: false }),
      Markdown,
    ],
    content: value,
    editable: !disabled,
    editorProps: {
      handleKeyDown: (view, event) => {
        const mod = event.ctrlKey || event.metaKey;
        const currentEditor = editorRef.current;
        if (mod && event.key.toLowerCase() === 't' && !event.shiftKey) {
          event.preventDefault();
          currentEditor?.chain().focus().unsetAllMarks().clearNodes().run();
          return true;
        }
        if (mod && event.shiftKey && ['1', '2', '3'].includes(event.key)) {
          event.preventDefault();
          currentEditor?.chain().focus().toggleHeading({ level: Number(event.key) as 1 | 2 | 3 }).run();
          return true;
        }
        if (mod && !event.shiftKey && event.key.toLowerCase() === 's') {
          event.preventDefault();
          currentEditor?.chain().focus().toggleStrike().run();
          return true;
        }
        if (mod && !event.shiftKey && event.key.toLowerCase() === 'k') {
          event.preventDefault();
          if (currentEditor) {
            setLinkUrl(currentEditor.getAttributes('link').href || '');
            setLinkError('');
            setLinkDialogOpen(true);
          }
          return true;
        }
        if (event.key !== 'Tab') return false;
        if (!currentEditor) return false;
        if (currentEditor.isActive('listItem')) {
          const chain = currentEditor.chain().focus();
          if (event.shiftKey) chain.liftListItem('listItem').run();
          else chain.sinkListItem('listItem').run();
          return true;
        }
        if (event.shiftKey) {
          const { from } = view.state.selection;
          const beforeCursor = view.state.doc.textBetween(Math.max(0, from - 2), from, '\n');
          if (beforeCursor.endsWith('  ')) {
            view.dispatch(view.state.tr.delete(from - 2, from));
            return true;
          }
          return false;
        }
        const { from, to } = view.state.selection;
        view.dispatch(view.state.tr.insertText('  ', from, to));
        return true;
      },
      attributes: {
        'aria-label': label,
        class: 'compose-rich-text-editor min-h-64 px-4 py-3 text-foreground !outline-none focus:!outline-none sm:min-h-80 [&_[style*=text-align]]:text-inherit [&_a]:text-accent [&_a]:underline [&_blockquote]:my-3 [&_blockquote]:border-l-4 [&_blockquote]:border-border-strong [&_blockquote]:pl-4 [&_blockquote]:text-muted [&_code]:rounded [&_code]:bg-surface-raised [&_code]:px-1 [&_code]:font-mono [&_pre]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-surface-raised [&_pre]:p-3 [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_pre_code]:text-sm [&_img]:my-3 [&_img]:h-auto [&_img]:max-w-full [&_img]:rounded [&_h1]:my-4 [&_h1]:text-3xl [&_h1]:font-bold [&_h2]:my-3 [&_h2]:text-2xl [&_h2]:font-bold [&_h3]:my-2 [&_h3]:text-xl [&_h3]:font-semibold [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:my-2 [&_ul]:list-disc [&_ul]:pl-6',
      },
      transformPastedHTML: html => {
        const template = document.createElement('template');
        template.innerHTML = html;
        template.content.querySelectorAll('script, style, meta, link, xml, o\\:p').forEach(node => node.remove());
        template.content.querySelectorAll('*').forEach(element => {
          for (const attribute of Array.from(element.attributes)) {
            if (attribute.name === 'style' || attribute.name === 'class' || attribute.name.startsWith('data-') || attribute.name.startsWith('on') || attribute.name === 'id') {
              element.removeAttribute(attribute.name);
            }
          }
          if (element.tagName === 'A') {
            const href = element.getAttribute('href');
            if (!href || !/^(?:https?:|mailto:|tel:)/i.test(href)) element.removeAttribute('href');
            element.removeAttribute('target');
            element.removeAttribute('rel');
          }
        });
        return template.innerHTML;
      },
      transformPastedText: (text, plain) => {
        if (plain && /[`*_~\[\]#>-]|\n\s*\d+\.\s/.test(text)) {
          const markdown = editorRef.current?.markdown?.parse(text);
          const currentEditor = editorRef.current;
          if (markdown && currentEditor) {
            const container = document.createElement('div');
            const serialized = DOMSerializer.fromSchema(currentEditor.schema).serializeFragment(
              currentEditor.schema.nodeFromJSON(markdown).content,
            );
            const wrapper = document.createElement('div');
            wrapper.appendChild(serialized);
            container.appendChild(wrapper);
            return container.innerHTML;
          }
        }
        return text;
      },
    },
    onUpdate: ({ editor: currentEditor }) => onChangeAction(currentEditor.getHTML()),
    onSelectionUpdate: () => setAlignmentVersion(version => version + 1),
  });
  editorRef.current = editor;

  useEffect(() => {
    if (editor && editor.getHTML() !== value) editor.commands.setContent(value || '', { emitUpdate: false });
  }, [editor, value]);

  useEffect(() => {
    editor?.setEditable(!disabled);
  }, [disabled, editor]);

  if (!editor) return <div className="min-h-64 sm:min-h-80" aria-busy="true" />;

  const currentAlignment = editor.getAttributes('paragraph').textAlign || editor.getAttributes('heading').textAlign || 'left';
  const nextAlignment = currentAlignment === 'left' ? 'center' : currentAlignment === 'center' ? 'right' : 'left';
  const AlignmentIcon = currentAlignment === 'left' ? AlignLeft : currentAlignment === 'center' ? AlignCenter : AlignRight;
  const alignmentLabel = t(`align${currentAlignment.charAt(0).toUpperCase()}${currentAlignment.slice(1)}`);
  const cursorMarks = editor.state.storedMarks ?? editor.state.selection.$from.marks();
  const currentTextColor = editor.state.selection.empty
    ? cursorMarks.find(mark => mark.type.name === 'textStyle')?.attrs.color as string | undefined
    : editor.getAttributes('textStyle').color as string | undefined;
  const currentHighlightColor = editor.state.selection.empty
    ? cursorMarks.find(mark => mark.type.name === 'highlight')?.attrs.color as string | undefined
    : editor.getAttributes('highlight').color as string | undefined;
  void alignmentVersion;

  function applyColor(kind: ColorPopup, color: string | null) {
    if (!editor) return;
    if (kind === 'text') {
      const chain = editor.chain().focus();
      chain.setColor(color || '#000000').run();
      if (color) {
        const updated = [color, ...recentTextColors.filter(item => item.toLowerCase() !== color.toLowerCase())].slice(0, 10);
        setRecentTextColors(updated);
        try { localStorage.setItem(TEXT_COLOR_STORAGE_KEY, JSON.stringify(updated)); } catch { /* Keep working without persistent storage. */ }
      }
    } else {
      const chain = editor.chain().focus();
      if (color) chain.setHighlight({ color }).run();
      else chain.unsetHighlight().run();
      if (color) {
        const updated = [color, ...recentHighlightColors.filter(item => item.toLowerCase() !== color.toLowerCase())].slice(0, 10);
        setRecentHighlightColors(updated);
        try { localStorage.setItem(HIGHLIGHT_COLOR_STORAGE_KEY, JSON.stringify(updated)); } catch { /* Keep working without persistent storage. */ }
      }
    }
    setColorPopup(null);
  }

  const actions: ToolbarAction[] = [
    { id: 'clearFormatting', label: t('clearFormatting'), icon: Type, run: () => editor.chain().focus().unsetAllMarks().clearNodes().run() },
    { id: 'bold', label: t('bold'), icon: Bold, active: editor.isActive('bold'), run: () => editor.chain().focus().toggleBold().run() },
    { id: 'italic', label: t('italic'), icon: Italic, active: editor.isActive('italic'), run: () => editor.chain().focus().toggleItalic().run() },
    { id: 'underline', label: t('underline'), icon: UnderlineIcon, active: editor.isActive('underline'), run: () => editor.chain().focus().toggleUnderline().run() },
    { id: 'strikethrough', label: t('strikethrough'), icon: Strikethrough, active: editor.isActive('strike'), run: () => editor.chain().focus().toggleStrike().run() },
    { id: 'inlineCode', label: t('inlineCode'), icon: Code2, active: editor.isActive('code'), run: () => editor.chain().focus().toggleCode().run() },
    { id: 'link', label: t('link'), icon: LinkIcon, active: editor.isActive('link'), run: () => {
      setLinkUrl(editor.getAttributes('link').href || '');
      setLinkError('');
      setLinkDialogOpen(true);
    } },
    { id: 'insertImage', label: t('insertImage'), icon: ImageIcon, run: () => {
      setImageUrl('');
      setImageAlt('');
      setImageWidth('100');
      setImageError('');
      setImageDialogOpen(true);
    } },
    { id: 'heading1', label: t('heading1'), icon: Heading1, active: editor.isActive('heading', { level: 1 }), run: () => editor.chain().focus().toggleHeading({ level: 1 }).run() },
    { id: 'heading2', label: t('heading2'), icon: Heading2, active: editor.isActive('heading', { level: 2 }), run: () => editor.chain().focus().toggleHeading({ level: 2 }).run() },
    { id: 'heading3', label: t('heading3'), icon: Heading3, active: editor.isActive('heading', { level: 3 }), run: () => editor.chain().focus().toggleHeading({ level: 3 }).run() },
    { id: 'divider', label: t('divider'), icon: SquareAxisHorizontal, run: () => editor.chain().focus().setHorizontalRule().run() },
    { id: 'bulletList', label: t('bulletList'), icon: List, active: editor.isActive('bulletList'), run: () => editor.chain().focus().toggleBulletList().run() },
    { id: 'numberedList', label: t('numberedList'), icon: ListOrdered, active: editor.isActive('orderedList'), run: () => editor.chain().focus().toggleOrderedList().run() },
    { id: 'codeBlock', label: t('codeBlock'), icon: Braces, active: editor.isActive('codeBlock'), run: () => {
      const { from, to, empty } = editor.state.selection;
      if (empty) {
        editor.chain().focus().toggleCodeBlock().run();
        return;
      }
      const selectedText = editor.state.doc.textBetween(from, to, '\n');
      if (!selectedText) return;
      editor.chain().focus().insertContentAt({ from, to }, { type: 'codeBlock', content: [{ type: 'text', text: selectedText }] }).run();
    } },
    { id: 'blockquote', label: t('blockquote'), icon: MessageSquareQuote, active: editor.isActive('blockquote'), run: () => editor.chain().focus().toggleBlockquote().run() },
    { id: 'alignment', label: alignmentLabel, icon: AlignmentIcon, active: currentAlignment !== 'left', run: () => editor.chain().focus().setTextAlign(nextAlignment).run() },
    { id: 'undo', label: t('undo'), icon: Undo2, disabled: !editor.can().undo(), run: () => editor.chain().focus().undo().run() },
    { id: 'redo', label: t('redo'), icon: Redo2, disabled: !editor.can().redo(), run: () => editor.chain().focus().redo().run() },
  ];

  function applyImage() {
    if (!editor) return;
    let url = imageUrl.trim();
    if (!url) return setImageError(t('invalidImageUrl'));
    if (!/^[a-z][a-z\d+.-]*:/i.test(url)) url = `https://${url}`;
    try {
      const parsed = new URL(url);
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error();
    } catch {
      setImageError(t('invalidImageUrl'));
      return;
    }
    const width = Number(imageWidth);
    if (!Number.isInteger(width) || width < 1 || width > 100) return setImageError(t('invalidImageWidth'));
    editor.chain().focus().setImage({ src: url, alt: imageAlt.trim(), width }).run();
    setImageDialogOpen(false);
  }

  function applyLink(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor) return;
    let url = linkUrl.trim();
    if (!url) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
      setLinkDialogOpen(false);
      return;
    }
    if (!/^[a-z][a-z\d+.-]*:/i.test(url)) url = `https://${url}`;
    try {
      const parsed = new URL(url);
      if (!['http:', 'https:', 'mailto:', 'tel:'].includes(parsed.protocol)) throw new Error();
    } catch {
      setLinkError(t('invalidLink'));
      return;
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
    setLinkDialogOpen(false);
  }

  const toolbarButton = ({ id, label: actionLabel, icon: Icon, active, disabled: actionDisabled, run }: ToolbarAction) => <button
    key={id} type="button" onMouseDown={event => event.preventDefault()} onClick={run} disabled={disabled || actionDisabled}
    aria-label={actionLabel} aria-pressed={active} title={actionLabel}
    className={`inline-flex h-9 w-9 items-center justify-center rounded-md p-0 transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${active ? 'bg-surface text-accent dark:bg-border-strong' : 'text-muted hover:bg-surface hover:text-foreground dark:hover:bg-border-strong dark:hover:text-control'}`}
  ><Icon className="h-4 w-4" aria-hidden="true" /></button>;

  const action = (id: string): ToolbarAction => actions.find(item => item.id === id)!;
  const primaryIds = ['bold', 'italic', 'underline', 'link', 'insertImage', 'heading3', 'bulletList', 'numberedList'];

  return <div className="appearance-focus-border relative overflow-visible rounded-lg bg-surface transition-all dark:bg-surface-raised">
    <div className="relative flex flex-wrap gap-0.5 rounded-t-lg bg-surface-raised p-1 dark:bg-surface-raised sm:gap-1 sm:p-2" role="toolbar" aria-label={t('toolbarLabel')}>
      {toolbarButton(action('clearFormatting'))}
      {(showMoreTools ? ['bold', 'italic', 'underline', 'strikethrough', 'inlineCode', 'link', 'insertImage', 'heading1', 'heading2', 'heading3', 'divider', 'bulletList', 'numberedList', 'codeBlock', 'blockquote', 'alignment'] : primaryIds).map(id => toolbarButton(action(id)))}
      {showMoreTools && (['text', 'highlight'] as const).map(kind => {
        const isText = kind === 'text';
        const Icon = isText ? CaseSensitive : PaintBucket;
        const colors = isText ? recentTextColors : recentHighlightColors;
        const currentColor = isText ? currentTextColor || '#000000' : currentHighlightColor;
        const visibleRecentColors = currentColor && colors[0]?.toLowerCase() === currentColor.toLowerCase()
          ? colors.slice(1, 10)
          : colors.slice(0, 9);
        const label = t(isText ? 'textColor' : 'highlightColor');
        return <div key={kind} data-color-popover>
          <button type="button" onMouseDown={event => event.preventDefault()} onClick={() => setColorPopup(current => current === kind ? null : kind)} disabled={disabled} aria-label={label} aria-expanded={colorPopup === kind} title={label} className="inline-flex h-9 w-9 items-center justify-center rounded-md p-0 text-muted transition-colors hover:bg-surface hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-border-strong dark:hover:text-control">
            <Icon className="h-4 w-4" aria-hidden="true" />
          </button>
          {colorPopup === kind && <div role="dialog" aria-label={label} className="compose-color-popover absolute left-1/2 top-full z-30 mt-1 w-[min(14rem,calc(100vw-2rem))] max-w-[calc(100vw-2rem)] -translate-x-1/2 space-y-1.5 rounded-lg border border-border bg-surface p-1.5 shadow-lg dark:bg-surface-raised md:w-[min(22rem,calc(100vw-1rem))] md:max-w-full md:space-y-3 md:p-3">
            <div>
              <p className="mb-1 text-xs font-medium text-muted md:mb-1.5">{t('currentColor')}</p>
              <div className="mb-1.5 flex items-center gap-2 md:mb-2">
                <span aria-label={`${t('currentColor')}: ${currentColor || t('highlightColorDefault')}`} title={t('currentColor')} className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border-strong" style={{ backgroundColor: currentColor || 'transparent' }}>{!currentColor && <CircleOff className="h-4 w-4 text-muted md:h-5 md:w-5" aria-hidden="true" />}</span>
                <button type="button" onMouseDown={event => event.preventDefault()} onClick={() => applyColor(kind, null)} aria-label={t(isText ? 'textColorDefault' : 'highlightColorDefault')} title={t('currentColor')} className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border-strong text-muted hover:bg-surface-raised"><RotateCcw className="h-4 w-4" aria-hidden="true" /></button>
              </div>
              <p className="mb-1 text-xs font-medium text-muted sm:mb-1.5">{t('recentColors')}</p>
              <div className="grid grid-cols-5 gap-x-4 gap-y-1 md:grid-cols-10 md:gap-1">
                {visibleRecentColors.map((color, index) => <button key={`${color}-${index}`} type="button" onMouseDown={event => event.preventDefault()} onClick={() => applyColor(kind, color)} aria-label={`${label} ${color}`} title={color} className="aspect-square h-auto min-h-0 min-w-0 w-full rounded border border-border-strong focus-visible:outline-2 focus-visible:outline-accent md:w-[min(1.5rem,100%)] lg:hover:scale-110" style={{ backgroundColor: color }} />)}
                <button type="button" onMouseDown={event => event.preventDefault()} onClick={() => colorPickerRef.current?.click()} aria-label={t('chooseColor')} title={t('chooseColor')} className="inline-flex aspect-square h-auto min-h-0 min-w-0 w-full items-center justify-center rounded border border-dashed border-control-border text-muted hover:bg-surface-raised md:w-[min(1.5rem,100%)]"><CirclePlus className="h-3 w-3 sm:h-4 sm:w-4" aria-hidden="true" /></button>
                <input ref={colorPickerRef} type="color" aria-label={t('chooseColor')} className="pointer-events-none absolute h-px w-px opacity-0" onChange={event => applyColor(kind, event.target.value)} />
              </div>
            </div>
            {(['light', 'dark'] as const).map(theme => <div key={theme}>
              <p className="mb-1 text-xs font-medium text-muted sm:mb-1.5">{t(isText ? (theme === 'light' ? 'darkTextColors' : 'lightTextColors') : (theme === 'light' ? 'lightFillColors' : 'darkFillColors'))}</p>
              <div className="grid grid-cols-5 gap-x-4 gap-y-1 md:grid-cols-10 md:gap-1">
                {NOTION_COLORS[theme].map(({ name, text, background }) => {
                  const color = isText ? text : background;
                  const colorName = name === 'Default'
                    ? t(theme === 'light' ? (isText ? 'blackColor' : 'whiteColor') : (isText ? 'whiteColor' : 'blackColor'))
                    : t(`colorNames.${name.toLowerCase()}`);
                  return <button key={name} type="button" onMouseDown={event => event.preventDefault()} onClick={() => applyColor(kind, color)} aria-label={`${label} ${colorName}`} title={colorName} className="aspect-square h-auto min-h-0 min-w-0 w-full rounded border border-border-strong focus-visible:outline-2 focus-visible:outline-accent md:w-[min(1.5rem,100%)] lg:hover:scale-110" style={{ backgroundColor: color }} />;
                })}
              </div>
            </div>)}
          </div>}
        </div>;
      })}
      <button type="button" onMouseDown={event => event.preventDefault()} onClick={() => setShowMoreTools(open => !open)} aria-label={t(showMoreTools ? 'hideMoreTools' : 'showMoreTools')} aria-expanded={showMoreTools} title={t(showMoreTools ? 'hideMoreTools' : 'showMoreTools')} className="inline-flex h-9 w-9 items-center justify-center rounded-md p-0 text-muted transition-colors hover:bg-surface hover:text-foreground dark:hover:bg-border-strong dark:hover:text-control">
        {showMoreTools ? <CircleMinus className="h-4 w-4" aria-hidden="true" /> : <CirclePlus className="h-4 w-4" aria-hidden="true" />}
      </button>
      {toolbarButton(action('undo'))}
      {toolbarButton(action('redo'))}
    </div>
    <EditorContent editor={editor} />

    {imageDialogOpen && <div className="fixed inset-0 z-50 flex items-center justify-center bg-overlay/60 p-4" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setImageDialogOpen(false); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="compose-image-title" className="w-full max-w-md space-y-4 rounded-xl border border-border bg-surface p-5 text-foreground shadow-xl dark:bg-surface-raised">
        <h2 id="compose-image-title" className="text-lg font-semibold">{t('insertImage')}</h2>
        <div>
          <label htmlFor="compose-image-url" className="block text-sm font-medium text-muted">{t('imageUrl')}</label>
          <input id="compose-image-url" type="text" inputMode="url" autoFocus value={imageUrl} onChange={event => { setImageUrl(event.target.value); setImageError(''); }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); applyImage(); } }} placeholder={t('imageUrlPlaceholder')} className="appearance-focus-border mt-1 w-full rounded-lg bg-surface px-3 py-2 text-foreground dark:bg-surface-raised" />
          <label htmlFor="compose-image-width" className="mt-3 block text-sm font-medium text-muted">{t('imageWidth')}</label>
          <div className="mt-1 flex items-center gap-2">
            <input id="compose-image-width" type="number" min="1" max="100" step="1" value={imageWidth} onChange={event => { setImageWidth(event.target.value); setImageError(''); }} className="appearance-focus-border w-24 rounded-lg bg-surface px-3 py-2 text-foreground dark:bg-surface-raised" />
            <span className="text-sm text-muted">%</span>
          </div>
          <label htmlFor="compose-image-alt" className="mt-3 block text-sm font-medium text-muted">{t('imageAlt')}</label>
          <input id="compose-image-alt" type="text" value={imageAlt} onChange={event => setImageAlt(event.target.value)} placeholder={t('imageAltPlaceholder')} className="appearance-focus-border mt-1 w-full rounded-lg bg-surface px-3 py-2 text-foreground dark:bg-surface-raised" />
          {imageError && <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">{imageError}</p>}
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={() => setImageDialogOpen(false)} className="rounded-lg border border-control-border px-3 py-2 text-sm text-muted hover:bg-surface-raised">{t('cancel')}</button>
          <button type="button" onClick={applyImage} className="rounded-lg bg-action px-3 py-2 text-sm font-medium text-accent-foreground hover:bg-action-hover">{t('insertImage')}</button>
        </div>
      </div>
    </div>}
    {linkDialogOpen && <div className="fixed inset-0 z-50 flex items-center justify-center bg-overlay/60 p-4" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setLinkDialogOpen(false); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="compose-link-title" className="w-full max-w-md space-y-4 rounded-xl border border-border bg-surface p-5 text-foreground shadow-xl dark:bg-surface-raised">
        <div>
          <h2 id="compose-link-title" className="text-lg font-semibold">{t('linkDialogTitle')}</h2>
          <label htmlFor="compose-link-url" className="mt-3 block text-sm font-medium text-muted">{t('linkUrl')}</label>
          <input id="compose-link-url" type="text" inputMode="url" autoFocus value={linkUrl} onChange={event => { setLinkUrl(event.target.value); setLinkError(''); }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); applyLink(event as unknown as React.FormEvent<HTMLFormElement>); } }} placeholder={t('linkPlaceholder')} className="appearance-focus-border mt-1 w-full rounded-lg bg-surface px-3 py-2 text-foreground dark:bg-surface-raised" />
          {linkError && <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">{linkError}</p>}
        </div>
        <div className="flex justify-end gap-2">
          {editor.isActive('link') && <button type="button" onClick={() => { editor.chain().focus().extendMarkRange('link').unsetLink().run(); setLinkDialogOpen(false); }} className="mr-auto rounded-lg px-3 py-2 text-sm text-muted hover:bg-surface-raised">{t('removeLink')}</button>}
          <button type="button" onClick={() => setLinkDialogOpen(false)} className="rounded-lg border border-control-border px-3 py-2 text-sm text-muted hover:bg-surface-raised">{t('cancel')}</button>
          <button type="button" onClick={() => applyLink({ preventDefault() {} } as React.FormEvent<HTMLFormElement>)} className="rounded-lg bg-action px-3 py-2 text-sm font-medium text-accent-foreground hover:bg-action-hover">{t('applyLink')}</button>
        </div>
      </div>
    </div>}
  </div>;
}
