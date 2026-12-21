'use client';

import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import Link from '@tiptap/extension-link';
import { Markdown } from '@tiptap/markdown';
import Mathematics from '@tiptap/extension-mathematics';
import 'katex/dist/katex.min.css';
import { DOMSerializer } from '@tiptap/pm/model';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Bold, Braces, Code2, Quote, FunctionSquare, Heading1, Heading2, Heading3, Italic, Link as LinkIcon, List, ListOrdered, Redo2, Sigma, Strikethrough, Underline as UnderlineIcon, Undo2 } from 'lucide-react';

type ComposeRichTextEditorProps = {
  value: string;
  onChangeAction: (value: string) => void;
  disabled?: boolean;
  label: string;
};

type ToolbarAction = {
  label: string;
  icon: typeof Bold;
  active?: boolean;
  disabled?: boolean;
  run: () => void;
};

export default function ComposeRichTextEditor({ value, onChangeAction, disabled = false, label }: ComposeRichTextEditorProps) {
  const t = useTranslations('Mail.compose.editorToolbar');
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const [linkError, setLinkError] = useState('');
  const [mathDialog, setMathDialog] = useState<'inline' | 'block' | null>(null);
  const [mathLatex, setMathLatex] = useState('');
  const mathPosition = useRef<number | null>(null);
  const editorRef = useRef<ReturnType<typeof useEditor>>(null);
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({ link: false }),
      Underline,
      Link.configure({ openOnClick: false, autolink: true, defaultProtocol: 'https' }),
      Markdown,
      Mathematics.configure({
        katexOptions: { throwOnError: false },
        inlineOptions: { onClick: (node, pos) => { mathPosition.current = pos; setMathLatex(node.attrs.latex); setMathDialog('inline'); } },
        blockOptions: { onClick: (node, pos) => { mathPosition.current = pos; setMathLatex(node.attrs.latex); setMathDialog('block'); } },
      }),
    ],
    content: value,
    editable: !disabled,
    editorProps: {
      attributes: {
        'aria-label': label,
        class: 'min-h-64 px-4 py-3 text-foreground !outline-none focus:!outline-none sm:min-h-80 [&_a]:text-accent [&_a]:underline [&_blockquote]:my-3 [&_blockquote]:border-l-4 [&_blockquote]:border-border-strong [&_blockquote]:pl-4 [&_blockquote]:text-muted [&_code]:rounded [&_code]:bg-surface-raised [&_code]:px-1 [&_code]:font-mono [&_pre]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-surface-raised [&_pre]:p-3 [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_pre_code]:text-sm [&_.tiptap-mathematics-render]:my-2 [&_.tiptap-mathematics-render[data-type=block-math]]:my-4 [&_.tiptap-mathematics-render[data-type=block-math]]:overflow-x-auto [&_h1]:my-4 [&_h1]:text-3xl [&_h1]:font-bold [&_h2]:my-3 [&_h2]:text-2xl [&_h2]:font-bold [&_h3]:my-2 [&_h3]:text-xl [&_h3]:font-semibold [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:my-2 [&_ul]:list-disc [&_ul]:pl-6',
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
  });
  editorRef.current = editor;

  useEffect(() => {
    if (editor && editor.getHTML() !== value) editor.commands.setContent(value || '', { emitUpdate: false });
  }, [editor, value]);

  useEffect(() => {
    editor?.setEditable(!disabled);
  }, [disabled, editor]);

  if (!editor) return <div className="min-h-64 sm:min-h-80" aria-busy="true" />;

  const actions: ToolbarAction[] = [
    { label: t('bold'), icon: Bold, active: editor.isActive('bold'), run: () => editor.chain().focus().toggleBold().run() },
    { label: t('italic'), icon: Italic, active: editor.isActive('italic'), run: () => editor.chain().focus().toggleItalic().run() },
    { label: t('underline'), icon: UnderlineIcon, active: editor.isActive('underline'), run: () => editor.chain().focus().toggleUnderline().run() },
    { label: t('strikethrough'), icon: Strikethrough, active: editor.isActive('strike'), run: () => editor.chain().focus().toggleStrike().run() },
    { label: t('inlineCode'), icon: Code2, active: editor.isActive('code'), run: () => editor.chain().focus().toggleCode().run() },
    { label: t('codeBlock'), icon: Braces, active: editor.isActive('codeBlock'), run: () => editor.chain().focus().toggleCodeBlock().run() },
    { label: t('heading1'), icon: Heading1, active: editor.isActive('heading', { level: 1 }), run: () => editor.chain().focus().toggleHeading({ level: 1 }).run() },
    { label: t('heading2'), icon: Heading2, active: editor.isActive('heading', { level: 2 }), run: () => editor.chain().focus().toggleHeading({ level: 2 }).run() },
    { label: t('heading3'), icon: Heading3, active: editor.isActive('heading', { level: 3 }), run: () => editor.chain().focus().toggleHeading({ level: 3 }).run() },
    { label: t('bulletList'), icon: List, active: editor.isActive('bulletList'), run: () => editor.chain().focus().toggleBulletList().run() },
    { label: t('numberedList'), icon: ListOrdered, active: editor.isActive('orderedList'), run: () => editor.chain().focus().toggleOrderedList().run() },
    { label: t('blockquote'), icon: Quote, active: editor.isActive('blockquote'), run: () => editor.chain().focus().toggleBlockquote().run() },
    { label: t('inlineEquation'), icon: Sigma, active: editor.isActive('inlineMath'), run: () => {
      const { from, to } = editor.state.selection;
      if (from !== to) {
        const selectedText = editor.state.doc.textBetween(from, to, ' ');
        if (selectedText.trim()) {
          editor.chain().focus().deleteSelection().run();
          editor.commands.insertInlineMath({ latex: selectedText.trim(), pos: from });
          return;
        }
      }
      mathPosition.current = from;
      setMathLatex(editor.isActive('inlineMath') ? editor.getAttributes('inlineMath').latex : '');
      setMathDialog('inline');
    } },
    { label: t('blockEquation'), icon: FunctionSquare, active: editor.isActive('blockMath'), run: () => {
      mathPosition.current = editor.state.selection.from;
      setMathLatex(editor.isActive('blockMath') ? editor.getAttributes('blockMath').latex : '');
      setMathDialog('block');
    } },
    { label: t('link'), icon: LinkIcon, active: editor.isActive('link'), run: () => {
      setLinkUrl(editor.getAttributes('link').href || '');
      setLinkError('');
      setLinkDialogOpen(true);
    } },
    { label: t('undo'), icon: Undo2, disabled: !editor.can().undo(), run: () => editor.chain().focus().undo().run() },
    { label: t('redo'), icon: Redo2, disabled: !editor.can().redo(), run: () => editor.chain().focus().redo().run() },
  ];

  function applyMath(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor || !mathDialog || !mathLatex.trim()) return;
    const position = mathPosition.current ?? editor.state.selection.from;
    const latex = mathLatex.trim();
    const existingNode = editor.state.doc.nodeAt(position);
    if (existingNode?.type.name === (mathDialog === 'inline' ? 'inlineMath' : 'blockMath')) {
      if (mathDialog === 'inline') editor.commands.updateInlineMath({ latex, pos: position });
      else editor.commands.updateBlockMath({ latex, pos: position });
    } else if (mathDialog === 'inline') editor.commands.insertInlineMath({ latex, pos: position });
    else editor.commands.insertBlockMath({ latex, pos: position });
    mathPosition.current = null;
    setMathDialog(null);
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

  return <div className="overflow-hidden rounded-lg border border-control-border bg-surface transition-all focus-within:border-transparent focus-within:ring-2 focus-within:ring-search-focus dark:border-border-strong dark:bg-surface-raised">
    <div className="flex flex-wrap gap-1 bg-surface-raised p-2 dark:bg-surface-raised" role="toolbar" aria-label={t('toolbarLabel')}>
      {actions.map(({ label: actionLabel, icon: Icon, active, disabled: actionDisabled, run }) => <button
        key={actionLabel} type="button" onMouseDown={event => event.preventDefault()} onClick={run} disabled={disabled || actionDisabled}
        aria-label={actionLabel} aria-pressed={active} title={actionLabel}
        className={`inline-flex h-9 w-9 items-center justify-center rounded-md p-0 transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${active ? 'bg-surface text-accent dark:bg-border-strong' : 'text-muted hover:bg-surface hover:text-foreground dark:hover:bg-border-strong dark:hover:text-control'}`}
      ><Icon className="h-4 w-4" aria-hidden="true" /></button>)}
    </div>
    <EditorContent editor={editor} />
    {mathDialog && <div className="fixed inset-0 z-50 flex items-center justify-center bg-overlay/60 p-4" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) { mathPosition.current = null; setMathDialog(null); } }}>
      <div role="dialog" aria-modal="true" aria-labelledby="compose-math-title" className="w-full max-w-sm space-y-3 rounded-xl border border-border bg-surface p-4 text-foreground shadow-xl dark:bg-surface-raised">
        <h2 id="compose-math-title" className="text-base font-semibold">{t(mathDialog === 'inline' ? 'inlineEquation' : 'blockEquation')}</h2>
        <label htmlFor="compose-math-latex" className="sr-only">{t('equationLatex')}</label>
        <input id="compose-math-latex" autoFocus value={mathLatex} onChange={event => setMathLatex(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); applyMath(event as unknown as React.FormEvent<HTMLFormElement>); } }} placeholder={t('equationPlaceholder')} className="w-full rounded-lg border border-control-border bg-surface px-3 py-2 font-mono text-sm text-foreground outline-none focus:border-transparent focus:ring-2 focus:ring-search-focus dark:border-border-strong dark:bg-surface-raised" />
        <div className="flex justify-end gap-2">
          <button type="button" onClick={() => { mathPosition.current = null; setMathDialog(null); }} className="rounded-lg border border-control-border px-3 py-2 text-sm text-muted hover:bg-surface-raised">{t('cancel')}</button>
          <button type="button" onClick={() => applyMath({ preventDefault() {} } as React.FormEvent<HTMLFormElement>)} disabled={!mathLatex.trim()} className="rounded-lg bg-action px-3 py-2 text-sm font-medium text-accent-foreground hover:bg-action-hover disabled:opacity-50">{t('insertEquation')}</button>
        </div>
      </div>
    </div>}
    {linkDialogOpen && <div className="fixed inset-0 z-50 flex items-center justify-center bg-overlay/60 p-4" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setLinkDialogOpen(false); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="compose-link-title" className="w-full max-w-md space-y-4 rounded-xl border border-border bg-surface p-5 text-foreground shadow-xl dark:bg-surface-raised">
        <div>
          <h2 id="compose-link-title" className="text-lg font-semibold">{t('linkDialogTitle')}</h2>
          <label htmlFor="compose-link-url" className="mt-3 block text-sm font-medium text-muted">{t('linkUrl')}</label>
          <input id="compose-link-url" type="url" inputMode="url" autoFocus value={linkUrl} onChange={event => { setLinkUrl(event.target.value); setLinkError(''); }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); applyLink(event as unknown as React.FormEvent<HTMLFormElement>); } }} placeholder={t('linkPlaceholder')} className="mt-1 w-full rounded-lg border border-control-border bg-surface px-3 py-2 text-foreground outline-none focus:border-transparent focus:ring-2 focus:ring-search-focus dark:border-border-strong dark:bg-surface-raised" />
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
