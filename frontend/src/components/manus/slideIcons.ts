import type { ComponentType } from "react";
import {
  Sparkles,
  ShieldCheck,
  Camera,
  Video,
  Flame,
  AudioLines,
  Headphones,
  Network,
  Wifi,
  Phone,
  Fingerprint,
  Wrench,
  Cpu,
  Database,
  MonitorCog,
  ClipboardList,
  Grid,
  Building,
  Store,
  House,
  Warehouse,
  Cart,
  type IconProps,
} from "./icons";

/**
 * The glyphs by name, so a hero slide stored in the database can ask for one.
 *
 * A slide names its icon as a string because it is a document, not code. The
 * keys are what get written into Mongo, so they are the one thing here that
 * must not be renamed: a slide holding a key that no longer resolves would
 * lose its icon, which is why `slideIcon` falls back rather than returning
 * undefined and letting the hero try to render nothing as a component.
 */
const SLIDE_ICONS: Record<string, ComponentType<IconProps>> = {
  sparkles: Sparkles,
  shield: ShieldCheck,
  camera: Camera,
  video: Video,
  flame: Flame,
  audio: AudioLines,
  headphones: Headphones,
  network: Network,
  wifi: Wifi,
  phone: Phone,
  fingerprint: Fingerprint,
  wrench: Wrench,
  cpu: Cpu,
  database: Database,
  monitor: MonitorCog,
  clipboard: ClipboardList,
  grid: Grid,
  building: Building,
  store: Store,
  house: House,
  warehouse: Warehouse,
  cart: Cart,
};

/** Every key an admin can pick from, in the order the picker shows them. */
export const SLIDE_ICON_KEYS = Object.keys(SLIDE_ICONS);

export const slideIcon = (key?: string): ComponentType<IconProps> =>
  (key && SLIDE_ICONS[key]) || SLIDE_ICONS.sparkles;
