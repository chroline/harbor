"use client";

import type { ComponentProps, CSSProperties } from "react";
import {
  EmojiPicker as EmojiPickerPrimitive,
  type EmojiData,
  type EmojiPickerListCategoryHeaderProps,
  type EmojiPickerListEmojiProps,
  type EmojiPickerListRowProps,
  type SkinTone,
} from "frimousse";
import { Search, Loader } from "@/lib/icons";
import { cn } from "@/lib/utils";
import { useSurface } from "@/lib/surface-context";
import { SURFACE_BG } from "@/lib/surface-classes";

const MAX_NOTO_EMOJI_VERSION = 15.1;

const SKIN_TONE_KEYS = [
  "none",
  "light",
  "medium-light",
  "medium",
  "medium-dark",
  "dark",
] as const;

type NonNoneSkinTone = Exclude<SkinTone, "none">;

interface RawEmojibaseEmoji {
  emoji: string;
  group?: number;
  subgroup?: number;
  label: string;
  version: number;
  tags?: string[];
  skins?: Array<{ emoji: string; tone: number | number[] }>;
}

interface RawEmojibaseMessages {
  groups: Array<{ key: string; message: string; order: number }>;
  subgroups: Array<{ key: string; message: string; order: number }>;
  skinTones: Array<{ key: NonNoneSkinTone; message: string }>;
}

function capitalize(value: string) {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

let cachedEmojiData: Promise<EmojiData> | null = null;

/**
 * Loads Emojibase English data from the bundled package so the picker works
 * offline and complies with Harbor's Tauri CSP (no external CDN fetches).
 */
export function resolveLocalEmojiData(): Promise<EmojiData> {
  if (!cachedEmojiData) {
    cachedEmojiData = Promise.all([
      import("emojibase-data/en/data.json"),
      import("emojibase-data/en/messages.json"),
    ]).then(([dataMod, messagesMod]) => {
      const rawEmojis = dataMod.default as RawEmojibaseEmoji[];
      const rawMessages = messagesMod.default as RawEmojibaseMessages;
      const countryFlagSubgroup = rawMessages.subgroups.find(
        (s) => s.key === "country-flag" || s.key === "subdivision-flag",
      );
      const categories = rawMessages.groups
        .filter((g) => g.key !== "component")
        .map((g) => ({ index: g.order, label: capitalize(g.message) }));
      const skinTones = rawMessages.skinTones.reduce(
        (acc, tone) => {
          acc[tone.key] = capitalize(tone.message);
          return acc;
        },
        {} as Record<NonNoneSkinTone, string>,
      );
      const emojis: EmojiData["emojis"] = [];
      for (const item of rawEmojis) {
        if (
          typeof item.group !== "number" ||
          item.version > MAX_NOTO_EMOJI_VERSION
        ) {
          continue;
        }
        let skins: Record<NonNoneSkinTone, string> | undefined;
        let aliases: string[] | undefined;
        if (item.skins) {
          const singleTone = item.skins.filter(
            (s) => typeof s.tone === "number",
          );
          if (singleTone.length > 0) {
            skins = singleTone.reduce(
              (acc, s) => {
                const key = SKIN_TONE_KEYS[s.tone as number];
                if (key && key !== "none") acc[key] = s.emoji;
                return acc;
              },
              {} as Record<NonNoneSkinTone, string>,
            );
          }
          const multiTone = item.skins
            .filter((s) => Array.isArray(s.tone))
            .map((s) => s.emoji);
          if (multiTone.length > 0) aliases = multiTone;
        }
        emojis.push({
          emoji: item.emoji,
          category: item.group,
          version: item.version,
          label: capitalize(item.label),
          tags: item.tags ?? [],
          countryFlag:
            countryFlagSubgroup && item.subgroup === countryFlagSubgroup.order
              ? true
              : undefined,
          skins,
          aliases,
        });
      }
      return {
        locale: "en",
        emojis,
        categories,
        skinTones,
      };
    });
  }
  return cachedEmojiData;
}

export function EmojiPicker({
  className,
  style,
  resolveEmojiData = resolveLocalEmojiData,
  ...props
}: ComponentProps<typeof EmojiPickerPrimitive.Root>) {
  return (
    <EmojiPickerPrimitive.Root
      data-slot="emoji-picker"
      resolveEmojiData={resolveEmojiData}
      className={cn(
        "isolate flex h-full w-fit flex-col overflow-hidden rounded-xl text-foreground",
        className,
      )}
      style={
        {
          "--frimousse-emoji-font": "var(--font-emoji)",
          ...style,
        } as CSSProperties
      }
      {...props}
    />
  );
}

export function EmojiPickerSearch({
  className,
  ...props
}: ComponentProps<typeof EmojiPickerPrimitive.Search>) {
  return (
    <div
      data-slot="emoji-picker-search-wrapper"
      className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3"
    >
      <Search className="size-3.5 shrink-0 text-muted-foreground" />
      <EmojiPickerPrimitive.Search
        data-slot="emoji-picker-search"
        className={cn(
          "flex h-full w-full bg-transparent text-[length:var(--fs-body-compact,0.8125rem)] leading-[var(--lh-body-compact,1.125rem)] text-foreground outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50",
          className,
        )}
        {...props}
      />
    </div>
  );
}

function EmojiPickerRow({
  children,
  className,
  ...props
}: EmojiPickerListRowProps) {
  return (
    <div
      {...props}
      data-slot="emoji-picker-row"
      className={cn("scroll-my-1 px-1.5", className)}
    >
      {children}
    </div>
  );
}

function EmojiPickerEmoji({
  emoji,
  className,
  ...props
}: EmojiPickerListEmojiProps) {
  return (
    <button
      type="button"
      {...props}
      data-slot="emoji-picker-emoji"
      className={cn(
        "flex size-8 cursor-pointer items-center justify-center rounded-md text-lg leading-none transition-colors duration-80 data-[active]:bg-hover",
        className,
      )}
    >
      {emoji.emoji}
    </button>
  );
}

function EmojiPickerCategoryHeader({
  category,
  className,
  ...props
}: EmojiPickerListCategoryHeaderProps) {
  const surface = useSurface();
  return (
    <div
      {...props}
      data-slot="emoji-picker-category-header"
      className={cn(
        SURFACE_BG[surface],
        "px-2.5 pb-1.5 pt-2 text-[length:var(--fs-micro,0.6875rem)] font-medium leading-[var(--lh-micro,1rem)] text-muted-foreground",
        className,
      )}
    >
      {category.label}
    </div>
  );
}

export function EmojiPickerContent({
  className,
  ...props
}: ComponentProps<typeof EmojiPickerPrimitive.Viewport>) {
  return (
    <EmojiPickerPrimitive.Viewport
      data-slot="emoji-picker-viewport"
      className={cn(
        "relative flex-1 overflow-y-auto outline-none",
        className,
      )}
      {...props}
    >
      <EmojiPickerPrimitive.Loading
        data-slot="emoji-picker-loading"
        className="absolute inset-0 flex items-center justify-center text-muted-foreground"
      >
        <Loader className="size-4 animate-spin" />
      </EmojiPickerPrimitive.Loading>
      <EmojiPickerPrimitive.Empty
        data-slot="emoji-picker-empty"
        className="absolute inset-0 flex items-center justify-center text-xs text-muted-foreground"
      >
        No emoji found.
      </EmojiPickerPrimitive.Empty>
      <EmojiPickerPrimitive.List
        data-slot="emoji-picker-list"
        className="select-none pb-1.5"
        components={{
          Row: EmojiPickerRow,
          Emoji: EmojiPickerEmoji,
          CategoryHeader: EmojiPickerCategoryHeader,
        }}
      />
    </EmojiPickerPrimitive.Viewport>
  );
}
