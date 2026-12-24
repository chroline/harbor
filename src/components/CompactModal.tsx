import {
  forwardRef,
  type ComponentPropsWithoutRef,
  type CSSProperties,
} from "react";
import { SizeProvider } from "@/lib/size-context";
import { cn } from "@/lib/utils";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

const COMPACT_MODAL_TYPE = {
  "--fs-title-compact": "1rem",
  "--lh-title-compact": "1.375rem",
  "--fs-body-compact": "0.8125rem",
  "--lh-body-compact": "1.125rem",
} as CSSProperties;

export function CompactModal({
  children,
  ...props
}: ComponentPropsWithoutRef<typeof Dialog>) {
  return (
    <SizeProvider size="compact">
      <Dialog {...props}>{children}</Dialog>
    </SizeProvider>
  );
}

export const CompactModalContent = forwardRef<
  HTMLDivElement,
  Omit<ComponentPropsWithoutRef<typeof DialogContent>, "size">
>(({ className, style, ...props }, ref) => (
  <DialogContent
    ref={ref}
    className={cn(
      "max-w-[26.25rem] p-5 text-[length:var(--fs-body-compact)] leading-[var(--lh-body-compact)]",
      className,
    )}
    style={{ ...COMPACT_MODAL_TYPE, ...style }}
    {...props}
  />
));
CompactModalContent.displayName = "CompactModalContent";

export function CompactModalHeader({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof DialogHeader>) {
  return <DialogHeader className={cn("mb-0 gap-2", className)} {...props} />;
}

export const CompactModalTitle = forwardRef<
  HTMLHeadingElement,
  ComponentPropsWithoutRef<typeof DialogTitle>
>(({ className, ...props }, ref) => (
  <DialogTitle
    ref={ref}
    className={cn("pr-7 [overflow-wrap:anywhere]", className)}
    {...props}
  />
));
CompactModalTitle.displayName = "CompactModalTitle";

export const CompactModalDescription = forwardRef<
  HTMLParagraphElement,
  ComponentPropsWithoutRef<typeof DialogDescription>
>(({ className, ...props }, ref) => (
  <DialogDescription
    ref={ref}
    className={cn("leading-[1.25rem]", className)}
    {...props}
  />
));
CompactModalDescription.displayName = "CompactModalDescription";

export function CompactModalFooter({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof DialogFooter>) {
  return (
    <DialogFooter
      className={cn(
        "-mx-5 -mb-5 mt-5 border-t-[0.0625rem] border-border px-5 py-3",
        className,
      )}
      {...props}
    />
  );
}
