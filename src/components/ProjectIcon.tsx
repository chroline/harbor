import { rem } from "@/lib/units";
import { cn } from "@/lib/utils";
import type { Project } from "../lib/bindings/Project";
import type { IconComponent } from "../lib/icon-context";

export const DEFAULT_PROJECT_EMOJI = "📁";

const legacyProjectIcons: Record<string, string> = {
  folder: "📁",
  code: "💻",
  terminal: "⌨️",
  rocket: "🚀",
  globe: "🌐",
  "book-open": "📖",
  lightbulb: "💡",
  "flask-conical": "🧪",
  layers: "📚",
  wrench: "🔧",
  star: "⭐",
  heart: "❤️",
};

export function resolveProjectEmoji(icon?: string | null): string {
  const trimmed = icon?.trim() ?? "";
  if (!trimmed) return DEFAULT_PROJECT_EMOJI;
  if (trimmed in legacyProjectIcons) return legacyProjectIcons[trimmed];
  return /[^\x00-\x7f]/.test(trimmed) ? trimmed : DEFAULT_PROJECT_EMOJI;
}

export function ProjectIcon({
  project,
  size = 18,
  className = "",
}: {
  project: Pick<Project, "icon">;
  size?: number | string;
  className?: string;
}) {
  const emoji = resolveProjectEmoji(project.icon);
  const dimension = typeof size === "number" ? rem(size) : size;
  return (
    <span
      className={cn("project-emoji", className)}
      style={{
        width: dimension,
        height: dimension,
        fontSize: `calc(${dimension} * 0.92)`,
      }}
      aria-hidden="true"
    >
      {emoji}
    </span>
  );
}

const glyphs = new Map<string, IconComponent>();

export function projectGlyph(icon: string): IconComponent {
  const emoji = resolveProjectEmoji(icon);
  if (!glyphs.has(emoji)) {
    glyphs.set(emoji, ({ size = 16, className }) => (
      <ProjectIcon project={{ icon: emoji }} size={size} className={className} />
    ));
  }
  return glyphs.get(emoji)!;
}
