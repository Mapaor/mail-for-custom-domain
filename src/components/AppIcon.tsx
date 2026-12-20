'use client';

import type { ReactNode } from 'react';
import {
  Activity, Archive, ArrowLeft, AtSign, Bell, ChevronDown, ChevronRight,
  ChevronsDownUp, ChevronsUpDown, Clock3, Download, Flag, Forward, Inbox,
  LogOut, Mail, MailOpen, Menu, Moon, MoreVertical, Paperclip, Pin, Reply,
  ReplyAll, RotateCcw, RefreshCw, Search, Send, Settings, Star, Sun, Trash2, Users, X,
  // Alternative silhouettes for the non-default presets.
  BellRing, CircleX, FolderArchive, Mailbox,
  MailPlus, Mails, PanelLeft, PenLine, ScanSearch, SearchCheck, SendHorizontal,
  Settings2, SlidersHorizontal, SquarePen, Trash, UserRound, UsersRound,
  type LucideIcon, type LucideProps,
} from 'lucide-react';
import { useAppearance } from '@/contexts/AppearanceContext';
import type { AppAppearance } from '@/lib/appearance';

export type AppIconName =
  | 'inbox' | 'sent' | 'compose' | 'search' | 'settings' | 'aliases'
  | 'users' | 'monitor' | 'trash' | 'archived' | 'starred' | 'sendStatus'
  | 'menu' | 'close' | 'signOut' | 'chevronRight' | 'chevronDown'
  | 'mail' | 'mailOpen' | 'star' | 'priority' | 'pin' | 'reply'
  | 'replyAll' | 'refresh' | 'themeDark' | 'themeLight' | 'actions'
  | 'back' | 'archive' | 'restore' | 'delete' | 'forward'
  | 'attachment' | 'download' | 'notification' | 'expand' | 'collapse';

export type AppIconProps = LucideProps & { name: AppIconName };

type LocalIconProps = LucideProps & { children: ReactNode };

function LocalIcon({ children, size = 24, color = 'currentColor', strokeWidth = 2,
  absoluteStrokeWidth, className, ...props }: LocalIconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 24 24"
      fill="none" stroke={color}
      strokeWidth={absoluteStrokeWidth && typeof size === 'number' && typeof strokeWidth === 'number'
        ? strokeWidth * 24 / size : strokeWidth}
      strokeLinecap="round" strokeLinejoin="round"
      role={props['aria-label'] || props['aria-labelledby'] ? 'img' : undefined}
      aria-hidden={props['aria-label'] || props['aria-labelledby'] ? undefined : true}
      className={className ? `app-icon ${className}` : 'app-icon'} {...props}>
      {children}
    </svg>
  );
}

function EditorialEnvelope(props: LucideProps) {
  return <LocalIcon {...props}>
    <path d="M18 10v9H3V7l8 6 3-2" />
    <path d="M3 7h11" />
    <path d="m14 7 5-5 3 3-5 5-4 1z" />
  </LocalIcon>;
}

function SproutMailbox(props: LucideProps) {
  return <LocalIcon {...props}>
    <path d="M3 19V9a6 6 0 0 1 12 0v10H3Z" />
    <path d="M15 12h5v7h-5M6 19v3m12-3v3M7 14h4" />
    <path d="M15 8c1-3 4-4 7-4-1 3-3 4-7 4Z" />
  </LocalIcon>;
}

function LogGrid(props: LucideProps) {
  return <LocalIcon {...props}>
    <rect x="3" y="3" width="18" height="18" rx="1" />
    <path d="M3 9h18M3 15h18M9 3v18" />
  </LocalIcon>;
}

type IconRenderer = (props: LucideProps) => ReactNode;

// Match the icons already used by the dashboard and mailbox in the default preset.
const defaultIcons = {
  inbox: Inbox,
  sent: Send,
  compose: Mail,
  search: Search,
  settings: Settings,
  aliases: AtSign,
  users: Users,
  monitor: Activity,
  trash: Trash2,
  archived: Archive,
  starred: Star,
  sendStatus: Clock3,
  menu: Menu,
  close: X,
  signOut: LogOut,
  chevronRight: ChevronRight,
  chevronDown: ChevronDown,
  mail: Mail,
  mailOpen: MailOpen,
  star: Star,
  priority: Flag,
  pin: Pin,
  reply: Reply,
  replyAll: ReplyAll,
  refresh: RefreshCw,
  themeDark: Moon,
  themeLight: Sun,
  actions: MoreVertical,
  back: ArrowLeft,
  archive: Archive,
  restore: RotateCcw,
  delete: Trash2,
  forward: Forward,
  attachment: Paperclip,
  download: Download,
  notification: Bell,
  expand: ChevronsUpDown,
  collapse: ChevronsDownUp,
} satisfies Record<AppIconName, LucideIcon>;

// Only meaningful shape changes need overrides; all other names retain their
// familiar default icon. Callers' fill, color and strokeWidth props pass through.
const iconOverrides: Record<Exclude<AppAppearance, 'default'>, Partial<Record<AppIconName, IconRenderer>>> = {
  soft: {
    inbox: Mailbox,
    sent: SendHorizontal,
    compose: MailPlus,
    search: SearchCheck,
    settings: Settings2,
    users: UsersRound,
    notification: BellRing,
    close: CircleX,
  },
  slate: {
    inbox: Mails,
    compose: SquarePen,
    search: ScanSearch,
    settings: SlidersHorizontal,
    monitor: LogGrid,
    menu: PanelLeft,
    trash: Trash,
  },
  linen: {
    inbox: Mailbox,
    sent: SendHorizontal,
    compose: EditorialEnvelope,
    search: ScanSearch,
    archived: FolderArchive,
    users: UserRound,
  },
  grove: {
    inbox: SproutMailbox,
    compose: PenLine,
    search: SearchCheck,
    settings: Settings2,
    users: UsersRound,
    notification: BellRing,
  },
};

export default function AppIcon({ name, ...props }: AppIconProps) {
  const { appearance } = useAppearance();
  const Icon = appearance === 'default'
    ? defaultIcons[name]
    : iconOverrides[appearance][name] ?? defaultIcons[name];
  return <Icon {...props} />;
}
