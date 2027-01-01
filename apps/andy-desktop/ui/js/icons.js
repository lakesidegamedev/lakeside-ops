// Line icons from Lucide (ISC licence), by the names the phone app uses.
import {
  Activity, AlignLeft, Archive, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowUpRight, Bell, BookOpen, Bot, Brain, Calendar, Camera, ChartBar, ChartLine,
  Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Circle, CircleCheck, CircleHelp, CircleStop, Clock, CloudOff, Code, Coins, Copy, Cpu, CreditCard, Database,
  Ellipsis, Eye, FileText, Flag, Flame, Folder, FolderOpen, Gauge, GitBranch, Globe, HardDrive, Hammer, Hand, History, House, Image, Info, Key, LayoutDashboard, List,
  ListChecks, ListPlus, Lock, Map as MapIcon, Maximize2, Menu, MessageCircle, Mic, MicOff, Minus, Monitor, Moon, OctagonAlert, Package, PanelLeft, PanelRight, Pause, Pencil,
  Play, Plug, Rocket, FlaskConical, MessageSquarePlus, Plus, Redo2, RefreshCw, Save, Search, Send, Server, Settings, Shield, ShieldCheck, Sparkle, Sparkles, Square, SquarePen, Sun, Target, Terminal,
  Ticket, Trash2, TriangleAlert, Undo2, User, UserPlus, Users, Volume2, WandSparkles, Wrench, X, Zap
} from "lucide";
import { svg } from "./dom.js";

const SET = {
  activity: Activity, archive: Archive, down: ArrowDown, left: ArrowLeft, right: ArrowRight, up: ArrowUp, out: ArrowUpRight, bell: Bell, check: Check,
  "chevron-down": ChevronDown, "chevron-left": ChevronLeft, "chevron-right": ChevronRight, "chevron-up": ChevronUp, circle: Circle, "circle-check": CircleCheck, "stop-circle": CircleStop,
  clock: Clock, "cloud-off": CloudOff, code: Code, copy: Copy, cpu: Cpu, more: Ellipsis, file: FileText, flame: Flame, folder: Folder, "folder-open": FolderOpen,
  gauge: Gauge, branch: GitBranch, globe: Globe, home: House, image: Image, key: Key, dashboard: LayoutDashboard, list: List, "list-plus": ListPlus, lock: Lock,
  expand: Maximize2, menu: Menu, chat: MessageCircle, mic: Mic, "mic-off": MicOff, minus: Minus, monitor: Monitor, moon: Moon, octagon: OctagonAlert, sidebar: PanelLeft,
  pane: PanelRight, pencil: Pencil, play: Play, plug: Plug, plus: Plus, redo: Redo2, refresh: RefreshCw, save: Save, search: Search, send: Send,
  board: Users, users: Users, "user-plus": UserPlus, eye: Eye, settings: Settings, sparkle: Sparkle, stop: Square, compose: SquarePen, sun: Sun, target: Target, terminal: Terminal, trash: Trash2, warning: TriangleAlert,
  rocket: Rocket, flask: FlaskConical, "chat-plus": MessageSquarePlus, shield: ShieldCheck,
  undo: Undo2, volume: Volume2, wand: WandSparkles, wrench: Wrench, x: X, bolt: Zap, chart: ChartLine, info: Info, history: History, text: AlignLeft
};

// Widgets and commands name their pictures the way Apple does.
const APPLE = [
  ["checklist", ListChecks], ["map", MapIcon], ["checkmark.shield", ShieldCheck], ["shield", Shield], ["sparkles", Sparkles], ["book", BookOpen],
  ["arrow.triangle.turn", Send], ["stop", CircleStop], ["arrow.clockwise", RefreshCw], ["play", Play], ["pause", Pause], ["arrow.triangle.branch", GitBranch],
  ["point.3", GitBranch], ["square.and.pencil", SquarePen], ["pencil", Pencil], ["arrow.uturn.backward", Undo2], ["archivebox", Archive], ["cpu", Cpu],
  ["brain", Brain], ["gauge", Gauge], ["chart.bar", ChartBar], ["chart", ChartLine], ["clock.arrow", History], ["clock", Clock], ["wrench", Wrench], ["hammer", Hammer],
  ["ticket", Ticket], ["shippingbox", Package], ["exclamationmark", TriangleAlert], ["display", Monitor], ["camera", Camera], ["questionmark", CircleHelp],
  ["target", Target], ["person.2", Users], ["person.3", Users], ["person", User], ["internaldrive", HardDrive], ["externaldrive", Database], ["cylinder", Database],
  ["waveform", Activity], ["heart", Activity], ["server", Server], ["network", Globe], ["globe", Globe], ["flag", Flag], ["dollarsign", Coins], ["banknote", Coins],
  ["creditcard", CreditCard], ["bell", Bell], ["bolt", Zap], ["flame", Flame], ["calendar", Calendar], ["bubble", MessageCircle], ["eye", Eye], ["hand", Hand],
  ["lock", Lock], ["key", Key], ["terminal", Terminal], ["doc", FileText], ["list", List], ["robot", Bot], ["checkmark", Check]
];

function draw(shape, size, weight) {
  return svg("svg", { viewBox: "0 0 24 24", width: size / 16 + "rem", height: size / 16 + "rem", fill: "none", stroke: "currentColor", "stroke-width": weight, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", class: "icon" }, shape.map(([tag, props]) => svg(tag, props)));
}
export const icon = (name, size = 18, weight = 1.7) => draw(SET[name] ?? Circle, size, weight);
export const appleIcon = (name, size = 16, weight = 1.8) => draw(APPLE.find(([sign]) => (name ?? "").includes(sign))?.[1] ?? Sparkles, size, weight);
