import {
  Archive,
  ArrowRight,
  ArrowUp,
  Bell,
  Bot,
  Calendar,
  ChartColumn,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleUserRound,
  Download,
  File,
  Flag,
  FolderOpen,
  Folders,
  Hash,
  Inbox,
  Kanban,
  Globe,
  Keyboard,
  Lock,
  LogOut,
  MonitorSmartphone,
  Moon,
  PanelLeft,
  Paperclip,
  Pencil,
  Plug,
  Plus,
  Power,
  Puzzle,
  Scale,
  ScrollText,
  Search,
  Settings,
  Sparkles,
  SunMoon,
  Users,
  type LucideIcon,
  X,
} from 'lucide-react';

/**
 * The one icon set (Lucide), drawn in the current text colour at one stroke
 * weight: 1.5 px on screen whatever the size (a non-scaling stroke), so a
 * 16, 20 or 24 px glyph reads alike.
 * Decorative; the control around it carries the accessible name.
 */
export type IconSize = 16 | 20 | 24;
function icon(Glyph: LucideIcon) {
  return function Icon({ size = 16 }: { size?: IconSize }) {
    return (
      <Glyph
        className="icon"
        size={size}
        strokeWidth={1.5}
        nonScalingStroke
        aria-hidden="true"
        focusable="false"
      />
    );
  };
}
export const SearchIcon = icon(Search);
export const InboxIcon = icon(Inbox);
/** The projects in the team's T3. */
export const ProjectsIcon = icon(Folders);
/** Sign out: the power symbol. */
export const PowerIcon = icon(Power);
/** The sidebar: opens and closes it. */
export const SidebarIcon = icon(PanelLeft);
export const PlusIcon = icon(Plus);
/** A channel's tasks, on the board. */
export const BoardIcon = icon(Kanban);
/** Confirm: go ahead with what was typed. */
export const ArrowIcon = icon(ArrowRight);
/** Send a message: up, into the conversation. */
export const SendIcon = icon(ArrowUp);
/** When a task is due. */
export const DueIcon = icon(Calendar);
/** How much a task matters; flagged in orange when it matters more. */
export const PriorityIcon = icon(Flag);
/** Attach a file to a message. */
export const AttachIcon = icon(Paperclip);
/** A file that downloads. */
export const FileIcon = icon(File);
/** Closes what was opened to make something, leaving it unmade. */
export const CloseIcon = icon(X);
/** Back to the place above, on a phone. */
export const BackIcon = icon(ChevronLeft);
/** A row that opens what it names. */
export const NextIcon = icon(ChevronRight);
/** A phone's channels tab: the channels and the team. */
export const HashIcon = icon(Hash);
/** Settings: what each section is, in the settings map and your menu. */
export const SettingsIcons = {
  bell: icon(Bell),
  bot: icon(Bot),
  chart: icon(ChartColumn),
  check: icon(Check),
  person: icon(CircleUserRound),
  download: icon(Download),
  folder: icon(FolderOpen),
  globe: icon(Globe),
  keyboard: icon(Keyboard),
  lock: icon(Lock),
  logOut: icon(LogOut),
  devices: icon(MonitorSmartphone),
  moon: icon(Moon),
  plug: icon(Plug),
  puzzle: icon(Puzzle),
  scale: icon(Scale),
  scroll: icon(ScrollText),
  settings: icon(Settings),
  sparkles: icon(Sparkles),
  appearance: icon(SunMoon),
  users: icon(Users),
  hash: icon(Hash),
  pencil: icon(Pencil),
  archive: icon(Archive),
};
