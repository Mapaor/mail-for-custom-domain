'use client';

import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import Link from '@tiptap/extension-link';
import { useEffect } from 'react';
import { Bold, Heading2, Italic, Link as LinkIcon, List, ListOrdered, Redo2, Strikethrough, Underline as UnderlineIcon, Undo2 } from 'lucide-react';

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
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({ link: false }),
      Underline,
      Link.configure({ openOnClick: false, autolink: true, defaultProtocol: 'https' }),
    ],
    content: value,
    editable: !disabled,
    editorProps: {
      attributes: {
        'aria-label': label,
        class: 'min-h-64 px-4 py-3 text-foreground outline-none sm:min-h-80 [&_a]:text-accent [&_a]:underline [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:my-2 [&_ul]:list-disc [&_ul]:pl-6',
      },
    },
    onUpdate: ({ editor: currentEditor }) => onChangeAction(currentEditor.getHTML()),
  });

  useEffect(() => {
    if (editor && editor.getHTML() !== value) editor.commands.setContent(value || '', { emitUpdate: false });
  }, [editor, value]);

  useEffect(() => {
    editor?.setEditable(!disabled);
  }, [disabled, editor]);

  if (!editor) return <div className="min-h-64 sm:min-h-80" aria-busy="true" />;

  const actions: ToolbarAction[] = [
    { label: 'Bold', icon: Bold, active: editor.isActive('bold'), run: () => editor.chain().focus().toggleBold().run() },
    { label: 'Italic', icon: Italic, active: editor.isActive('italic'), run: () => editor.chain().focus().toggleItalic().run() },
    { label: 'Underline', icon: UnderlineIcon, active: editor.isActive('underline'), run: () => editor.chain().focus().toggleUnderline().run() },
    { label: 'Strikethrough', icon: Strikethrough, active: editor.isActive('strike'), run: () => editor.chain().focus().toggleStrike().run() },
    { label: 'Heading', icon: Heading2, active: editor.isActive('heading', { level: 2 }), run: () => editor.chain().focus().toggleHeading({ level: 2 }).run() },
    { label: 'Bulleted list', icon: List, active: editor.isActive('bulletList'), run: () => editor.chain().focus().toggleBulletList().run() },
    { label: 'Numbered list', icon: ListOrdered, active: editor.isActive('orderedList'), run: () => editor.chain().focus().toggleOrderedList().run() },
    { label: 'Link', icon: LinkIcon, active: editor.isActive('link'), run: () => {
      if (editor.isActive('link')) editor.chain().focus().unsetLink().run();
      else {
        const url = window.prompt('Enter link URL');
        if (url) editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
      }
    } },
    { label: 'Undo', icon: Undo2, disabled: !editor.can().undo(), run: () => editor.chain().focus().undo().run() },
    { label: 'Redo', icon: Redo2, disabled: !editor.can().redo(), run: () => editor.chain().focus().redo().run() },
  ];

  return <div className="overflow-hidden rounded-lg border border-control-border bg-surface transition-all focus-within:border-transparent focus-within:ring focus-within:ring-search-focus dark:border-border-strong dark:bg-surface-raised">
    <div className="flex flex-wrap gap-1 border-b border-border bg-surface-raised p-2 dark:bg-surface-raised" role="toolbar" aria-label="Text formatting">
      {actions.map(({ label: actionLabel, icon: Icon, active, disabled: actionDisabled, run }) => <button
        key={actionLabel} type="button" onMouseDown={event => event.preventDefault()} onClick={run} disabled={disabled || actionDisabled}
        aria-label={actionLabel} aria-pressed={active} title={actionLabel}
        className={`rounded-md p-2 transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${active ? 'bg-surface text-accent dark:bg-border-strong' : 'text-muted hover:bg-surface hover:text-foreground dark:hover:bg-border-strong dark:hover:text-control'}`}
      ><Icon className="h-4 w-4" aria-hidden="true" /></button>)}
    </div>
    <EditorContent editor={editor} />
  </div>;
}
